SHELL := /bin/bash
.DEFAULT_GOAL := build

GOFUMPT_VERSION := v0.11.0
GOIMPORTS_VERSION := v0.48.0
GOLANGCI_LINT_VERSION := v2.11.4
OAPI_CODEGEN_VERSION := v2.8.0
GO_VERSION := $(shell awk '$$1 == "go" { print $$2; exit }' go.mod)
DOCKER ?= docker
BACKEND_IMAGE ?= retrom
WEB_IMAGE ?= retrom-web
IMAGE_TAG ?= latest
RETROM_DEV_CONFIG ?= $(abspath .dev-data/dev.mk)
-include $(RETROM_DEV_CONFIG)

RETROM_PROVIDER_CANDIDATE_ROOT ?=
RETROM_RUNTIME_INPUT_OUTPUT_ROOT ?= $(abspath .cache/runtime-inputs)
RETROM_PROVIDER_CACHE_ROOT ?= $(shell python3 scripts/runtime_provider_cache.py --repository-root "$(CURDIR)")
RETROM_PROVIDER_INSTALLED_ROOT ?= $(abspath $(RETROM_DEV_STATE_DIR)/runtime-providers/installed)
RETROM_PROVIDER_ACTIVE_PATH ?= $(abspath $(RETROM_DEV_STATE_DIR)/runtime-providers/active.json)
RETROM_DEPENDENCY_VERSIONS ?= 4.2.3
RETROM_ACTIVE_EMULATORJS_VERSION ?= 4.2.3
RETROM_DEPENDENCY_ROOT ?= $(abspath data)
RETROM_DEV_STATE_DIR ?= $(abspath .dev-data/dev-state)
RETROM_DATA_DIR ?= $(abspath .dev-data/data)
RETROM_MODE ?= test
RETROM_HTTP_ADDR ?= 127.0.0.1:8080
RETROM_PUBLIC_ORIGIN ?= http://localhost:4000
RETROM_ALLOW_INSECURE_PUBLIC_ORIGIN ?= true
RETROM_RPG_RUNTIME_ORIGIN_TEMPLATE ?= http://{runId}.rpg.localhost:4000
NEXT_DEV_HOST ?= 127.0.0.1
NEXT_DEV_PORT ?= 4000
NEXT_BACKEND_ORIGIN ?= http://$(RETROM_HTTP_ADDR)
NEXT_DEV_DIST_DIR ?= .next
NODE_HOME ?= $(abspath .cache/tools/node-v24.22.1-linux-x64)
NODE_PREPARE_MODE ?= repository
NPM := PATH="$(NODE_HOME)/bin:$$PATH" npm
GO_HOME ?= $(abspath .cache/tools/go$(GO_VERSION)-linux-amd64)
GO_PREPARE_MODE ?= auto
RETROM_HOST_PATH := $(PATH)
ifneq ($(GO_PREPARE_MODE),system)
export PATH := $(GO_HOME)/bin:$(RETROM_HOST_PATH)
endif
PLAYWRIGHT_BROWSERS_PATH ?= $(abspath .cache/tools/ms-playwright)
RETROM_CHROME_EXECUTABLE ?= $(abspath .cache/tools/retrom-chrome-for-testing)
export PLAYWRIGHT_BROWSERS_PATH
export RETROM_CHROME_EXECUTABLE

GO_PACKAGES := ./cmd/... ./internal/... ./migrations/...
API_OPENAPI_SOURCES := api/openapi.yaml $(sort $(wildcard api/runtime-provider/v1/*.schema.json)) \
	$(sort $(wildcard api/domains/*.yaml api/components/*.yaml))
API_CODEGEN_CONFIGS := $(sort $(wildcard api/codegen/*.yaml))
API_BUNDLE := .cache/generated/openapi.bundle.yaml
API_GO_GENERATED := internal/httpapi/generated/models.gen.go internal/httpapi/generated/server.gen.go internal/httpapi/generated/spec.gen.go

.PHONY: fmt fmt-check quality-structure-check install-deps install-go-formatters install-golangci-lint prepare-go prepare-node prepare-e2e-browser \
	build test lint-go backend-check web-install web-lint web-typecheck web-test web-build web-check integration-test api-bundle api-generate-go api-generate api-check \
	public-fixtures-generate public-fixtures-check web-e2e data-check prepare-deps deps-check release-input-digest ci ci-contracts dev build-backend-image \
	build-web-image build-images acceptance-prepare acceptance-case acceptance-report \
	runtime-provider-prepare runtime-provider-prepare-candidate runtime-provider-check runtime-provider-pin-release runtime-provider-verify-upgrade runtime-provider-cache-import \
	require-local-user pfb-init pfb-validate pfb-build pfb-up pfb-use pfb-restart pfb-down pfb-status pfb-logs pfb-verify \
	pfb-core-build pfb-provider-import pfb-migrate-storage pfb-data-reset pfb-remove pfb-destroy pfb-gateway-up pfb-gateway-down

.NOTPARALLEL: dev

install-deps: prepare-local-postgres prepare-postgres-tools prepare-go install-go-formatters install-golangci-lint prepare-deps web-install prepare-e2e-browser public-fixtures-check
	@go mod download

install-go-formatters: prepare-go
	@mkdir -p bin
	@if [[ ! -x bin/gofumpt ]] || [[ "$$(bin/gofumpt -version 2>&1)" != *"$(GOFUMPT_VERSION:v%=%)"* ]]; then GOBIN="$(abspath bin)" go install mvdan.cc/gofumpt@$(GOFUMPT_VERSION); fi
	@if [[ ! -x bin/goimports ]]; then GOBIN="$(abspath bin)" go install golang.org/x/tools/cmd/goimports@$(GOIMPORTS_VERSION); fi

install-golangci-lint: prepare-go
	@mkdir -p bin
	@if [[ ! -x bin/golangci-lint ]] || [[ "$$(bin/golangci-lint version 2>&1)" != *"$(GOLANGCI_LINT_VERSION:v%=%)"* ]]; then GOBIN="$(abspath bin)" go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION); fi

fmt: install-go-formatters
	@bin/gofumpt -w $$(find cmd internal migrations -name '*.go' -type f ! -path '*/generated/*' | sort)
	@bin/goimports -w $$(find cmd internal migrations -name '*.go' -type f ! -path '*/generated/*' | sort)

fmt-check: install-go-formatters
	@scripts/fmt-check.sh

quality-structure-check:
	@python3 scripts/test_quality_structure.py
	@python3 scripts/quality_structure.py

.PHONY: database-isolation-check
database-isolation-check:
	@python3 scripts/test_database_isolation.py
	@python3 scripts/database_isolation.py

api-bundle: $(API_BUNDLE)

$(API_BUNDLE): $(API_OPENAPI_SOURCES) scripts/openapi-bundle/main.go go.mod go.sum | prepare-go
	@mkdir -p $(@D)
	@go run ./scripts/openapi-bundle -input api/openapi.yaml -output $@

api-generate-go: $(API_GO_GENERATED)

$(API_GO_GENERATED) &: $(API_BUNDLE) $(API_CODEGEN_CONFIGS) go.mod go.sum | prepare-go
	@mkdir -p $(@D)
	@for config in $(API_CODEGEN_CONFIGS); do \
		go run github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@$(OAPI_CODEGEN_VERSION) --config "$$config" $(API_BUNDLE); \
	done

build: prepare-go api-generate-go
	@go build ./cmd/retrom

test: prepare-go api-generate-go
	@go test -p 4 -parallel 4 $(GO_PACKAGES)

lint-go: api-generate-go install-golangci-lint
	@python3 scripts/test_architecture_rules.py
	@go test ./scripts/sql-boundary ./scripts/lint-policy
	@go run ./scripts/sql-boundary
	@bin/golangci-lint run --allow-serial-runners --build-tags integration $(GO_PACKAGES)

backend-check: database-isolation-check quality-structure-check fmt-check build test lint-go

prepare-go:
	@if [[ "$(GO_PREPARE_MODE)" = system ]]; then \
		PATH="$(RETROM_HOST_PATH)"; export PATH; \
		test "$$(go env GOVERSION 2>/dev/null)" = "go$(GO_VERSION)" || { echo 'system Go version mismatch' >&2; exit 1; }; \
	elif [[ "$(GO_PREPARE_MODE)" = auto ]] && command -v go >/dev/null 2>&1 && [[ "$$(go env GOVERSION 2>/dev/null)" = "go$(GO_VERSION)" ]]; then \
		:; \
	else \
		test "$(GO_PREPARE_MODE)" = auto || test "$(GO_PREPARE_MODE)" = repository || { echo 'GO_PREPARE_MODE must be auto, repository or system' >&2; exit 2; }; \
		scripts/prepare-go.sh; \
	fi

prepare-node:
	@if [[ "$(NODE_PREPARE_MODE)" = system ]]; then \
		test "$$(node --version)" = "v$$(cat .node-version)" && test "$$(npm --version)" = "11.19.1" || { echo 'system Node/npm version mismatch' >&2; exit 1; }; \
	else \
		test "$(NODE_PREPARE_MODE)" = repository || { echo 'NODE_PREPARE_MODE must be repository or system' >&2; exit 2; }; \
		scripts/prepare-node.sh; \
	fi

web-install: prepare-node
	@cd web && $(NPM) ci

prepare-e2e-browser: web-install
	@PATH="$(NODE_HOME)/bin:$$PATH" PLAYWRIGHT_BROWSERS_PATH="$(PLAYWRIGHT_BROWSERS_PATH)" scripts/prepare-e2e-browser.sh

web-ui-check: prepare-node
	@cd web && "$(NODE_HOME)/bin/node" --test scripts/ui-style-rules.test.mjs
	@cd web && "$(NODE_HOME)/bin/node" scripts/check-ui-styles.mjs

web-lint: prepare-node web-ui-check
	@cd web && "$(NODE_HOME)/bin/node" --test scripts/lint-policy.test.mjs scripts/duplicates.test.mjs
	@cd web && $(NPM) run check:duplicates
	@cd web && $(NPM) run lint

web-typecheck: prepare-node
	@cd web && $(NPM) run typecheck

web-test: prepare-node
	@cd web && $(NPM) run test:ci

NEXT_DIST_DIR ?= .next

web-build: prepare-node
	@test "$(NEXT_DIST_DIR)" = ".next" || test "$(NEXT_DIST_DIR)" = ".next-build"
	@cd web && rm -rf "$(NEXT_DIST_DIR)" && NEXT_DIST_DIR="$(NEXT_DIST_DIR)" $(NPM) run build

web-check: quality-structure-check web-install web-lint web-typecheck web-test web-build

integration-test: prepare-go api-generate-go
	@go test -p 4 -parallel 4 -timeout 20m -tags=integration $(GO_PACKAGES)

api-generate: api-generate-go web-install
	@cd web && $(NPM) run api:generate

api-check: prepare-go web-install
	@scripts/api-check.sh

public-fixtures-generate:
	@python3 testdata/public-roms/dos-cache/build.py
	@python3 testdata/public-roms/gba-smoke/build.py
	@python3 testdata/public-roms/nes-smoke/build.py
	@python3 testdata/public-roms/snes-smoke/build.py
	@python3 testdata/public-roms/arcade-smoke/build.py
	@python3 testdata/public-roms/rpgmaker-smoke/build.py

public-fixtures-check:
	@go test ./testdata/public-roms/rpgmaker-smoke/generator
	@python3 testdata/public-roms/dos-cache/build.py --check
	@python3 scripts/test_dos_cache_fixture.py
	@python3 testdata/public-roms/gba-smoke/build.py --check
	@python3 testdata/public-roms/nes-smoke/build.py --check
	@python3 testdata/public-roms/snes-smoke/build.py --check
	@python3 testdata/public-roms/arcade-smoke/build.py --check
	@python3 testdata/public-roms/rpgmaker-smoke/build.py --check

web-e2e: prepare-postgres-tools prepare-go api-generate-go prepare-e2e-browser public-fixtures-check
	@PATH="$(NODE_HOME)/bin:$$PATH" scripts/acceptance/web-e2e.sh

data-check:
	@python3 scripts/test_local_user.py
	@python3 scripts/test_pfb.py
	@python3 -m unittest discover -s scripts -p 'test_pfb_network.py'
	@python3 -m unittest scripts.test_pfb_upstream_sync
	@python3 -m unittest scripts.test_pfb_init
	@python3 -m unittest scripts.test_pfb_data_reset
	@python3 scripts/test_pfb_runtime_tool.py
	@python3 scripts/test_pfb_server_data.py
	@python3 scripts/test_runtime_origin_topology.py
	@python3 scripts/test_prepare_toolchains.py
	@python3 scripts/test_makefile.py
	@python3 scripts/test_workflows.py
	@python3 scripts/test_ci_scope.py
	@python3 scripts/test_verify_backend_image.py
	@python3 scripts/test_acceptance_browser.py
	@python3 scripts/test_design_assets.py
	@python3 scripts/test_public_fixtures.py
	@python3 scripts/test_dependencies.py
	@python3 scripts/test_fbalpha2012_dat.py
	@python3 scripts/test_runtime_provider_contract.py
	@python3 scripts/test_runtime_providers.py
	@python3 scripts/test_runtime_inputs.py
	@python3 scripts/test_runtime_inputs_v2.py
	@python3 scripts/test_runtime_inputs_v3.py
	@python3 scripts/test_image_inputs.py
	@python3 scripts/test_image_input_digest.py
	@python3 scripts/test_runtime_provider_release.py
	@python3 scripts/test_runtime_provider_cache.py
	@python3 scripts/test_runtime_provider_shared_cache.py
	@python3 scripts/test_runtime_provider_permissions.py
	@python3 scripts/test_release_input_digest.py
	@python3 scripts/dependencies.py data-check --versions "$(RETROM_DEPENDENCY_VERSIONS)"

runtime-provider-prepare: prepare-node
	@PATH="$(NODE_HOME)/bin:$$PATH" python3 scripts/prepare_image_inputs.py --output-root "$(RETROM_RUNTIME_INPUT_OUTPUT_ROOT)" --cache-root "$(RETROM_PROVIDER_CACHE_ROOT)"

runtime-provider-cache-import:
	@test -n "$(SOURCE_ROOT)" || { echo 'SOURCE_ROOT is required' >&2; exit 2; }
	@python3 scripts/runtime_provider_cache_import.py --source-root "$(SOURCE_ROOT)" --cache-root "$(RETROM_PROVIDER_CACHE_ROOT)"

runtime-provider-prepare-candidate:
	@test -n "$(RETROM_PROVIDER_CANDIDATE_ROOT)" || { echo 'RETROM_PROVIDER_CANDIDATE_ROOT is required' >&2; exit 2; }
	@python3 scripts/runtime_providers.py prepare-candidate --candidate-root "$(RETROM_PROVIDER_CANDIDATE_ROOT)" --providers-root "$(dir $(RETROM_PROVIDER_ACTIVE_PATH))"

runtime-provider-check: runtime-provider-prepare

runtime-provider-pin-release: prepare-node
	@test -n "$(TAG)" || { echo 'TAG is required (for example v0.47.0)' >&2; exit 2; }
	@PATH="$(NODE_HOME)/bin:$$PATH" python3 scripts/runtime_provider_release.py --tag "$(TAG)" --manifest "$(abspath data/runtime-inputs.json)" --cache-root "$(RETROM_PROVIDER_CACHE_ROOT)"

runtime-provider-verify-upgrade:
	@test -n "$(RETROM_PROVIDER_CURRENT)" -a -n "$(RETROM_PROVIDER_CANDIDATE)" -a -n "$(RETROM_PROVIDER_CHECKPOINT_REFERENCES)" || { echo 'RETROM_PROVIDER_CURRENT, RETROM_PROVIDER_CANDIDATE and RETROM_PROVIDER_CHECKPOINT_REFERENCES are required' >&2; exit 2; }
	@python3 scripts/runtime_providers.py verify-upgrade --current "$(RETROM_PROVIDER_CURRENT)" --candidate "$(RETROM_PROVIDER_CANDIDATE)" --checkpoint-references "$(RETROM_PROVIDER_CHECKPOINT_REFERENCES)"

prepare-deps:
	@python3 scripts/dependencies.py prepare-auth --versions "$(RETROM_DEPENDENCY_VERSIONS)"

deps-check:
	@python3 scripts/dependencies.py deps-check --versions "$(RETROM_DEPENDENCY_VERSIONS)"

release-input-digest:
	@python3 scripts/release-input-digest.py --versions "$(RETROM_DEPENDENCY_VERSIONS)" --active "$(RETROM_ACTIVE_EMULATORJS_VERSION)"

.PHONY: workspace-check
workspace-check:
	@python3 workspace/catalog.py
	@python3 -m unittest discover -s workspace -p 'test_*.py'

.PHONY: migration-check migration-check-released migration-manifest pfb-gateway-test

.PHONY: acceptance-diagnostics-check
acceptance-diagnostics-check: prepare-node
	@PLAYWRIGHT_CHROMIUM_EXECUTABLE="$(RETROM_CHROME_EXECUTABLE)" "$(NODE_HOME)/bin/node" --test scripts/acceptance/*.test.mjs
migration-check:
	@python3 scripts/test_migrations.py
	@python3 scripts/migrations.py check

migration-check-released:
	@python3 scripts/migrations.py check --latest-release

migration-manifest:
	@test -n "$(TAG)" || { echo 'TAG is required' >&2; exit 2; }
	@python3 scripts/migrations.py snapshot --release-tag "$(TAG)" --output .artifacts/release/migrations.json

pfb-gateway-test:
	@python3 scripts/test_pfb_gateway.py

ci-contracts: workspace-check database-isolation-check quality-structure-check migration-check api-check data-check test-local-postgres

ci: workspace-check database-isolation-check quality-structure-check migration-check api-check backend-check web-check integration-test data-check test-local-postgres

require-local-user:
	@python3 scripts/local_user.py

.PHONY: prepare-local-postgres dev-stop test-local-postgres
prepare-local-postgres: require-local-user
	@if [[ -z "$(RETROM_DATABASE_URL)" ]]; then scripts/prepare-postgres.sh; fi

dev-stop: require-local-user
	@RETROM_DEV_STATE_DIR="$(RETROM_DEV_STATE_DIR)" RETROM_DATA_DIR="$(RETROM_DATA_DIR)" \
	 NEXT_DEV_HOST="$(NEXT_DEV_HOST)" NEXT_DEV_PORT="$(NEXT_DEV_PORT)" scripts/dev.sh --stop

test-local-postgres: require-local-user
	@scripts/prepare-postgres.sh
	@python3 -m unittest discover -s scripts -p 'test_dev_postgres*.py'

dev: require-local-user prepare-local-postgres prepare-go api-generate-go web-install
	@PATH="$(NODE_HOME)/bin:$$PATH" python3 scripts/image_input_digest.py --check >/dev/null
	@$(MAKE) prepare-deps
	@RETROM_DEV_STATE_DIR="$(RETROM_DEV_STATE_DIR)" \
	 RETROM_HTTP_ADDR="$(RETROM_HTTP_ADDR)" \
	 RETROM_PUBLIC_ORIGIN="$(RETROM_PUBLIC_ORIGIN)" \
	 RETROM_ALLOW_INSECURE_PUBLIC_ORIGIN="$(RETROM_ALLOW_INSECURE_PUBLIC_ORIGIN)" \
	 RETROM_RPG_RUNTIME_ORIGIN_TEMPLATE="$(RETROM_RPG_RUNTIME_ORIGIN_TEMPLATE)" \
	 RETROM_MODE="$(RETROM_MODE)" \
	 RETROM_DATA_DIR="$(RETROM_DATA_DIR)" \
	 RETROM_DATABASE_URL="$(RETROM_DATABASE_URL)" \
	 RETROM_DEPENDENCY_ROOT="$(RETROM_DEPENDENCY_ROOT)" \
	 RETROM_DEPENDENCY_VERSIONS="$(RETROM_DEPENDENCY_VERSIONS)" \
	 RETROM_ACTIVE_EMULATORJS_VERSION="$(RETROM_ACTIVE_EMULATORJS_VERSION)" \
	 RETROM_NODE="$(NODE_HOME)/bin/node" \
	 NEXT_DEV_HOST="$(NEXT_DEV_HOST)" \
	 NEXT_DEV_PORT="$(NEXT_DEV_PORT)" \
	 NEXT_BACKEND_ORIGIN="$(NEXT_BACKEND_ORIGIN)" \
	 NEXT_DIST_DIR="$(NEXT_DEV_DIST_DIR)" \
	 PATH="$(NODE_HOME)/bin:$$PATH" env \
	 -u RETROM_DEV_CONFIG \
	 -u RETROM_PROVIDER_CANDIDATE_ROOT \
	 -u RETROM_PROVIDER_CACHE_ROOT \
	 python3 scripts/prepare_image_inputs.py --run scripts/dev.sh

pfb-init: require-local-user
	@test -n "$(PFB)" || { echo 'PFB is required' >&2; exit 2; }
	@args=(init --root "$(CURDIR)" --pfb "$(PFB)"); \
	 if [[ -n "$(RUNTIME_ROOT)" ]]; then args+=(--runtime-root "$(RUNTIME_ROOT)"); fi; \
	 if [[ -n "$(CORE_ROOTS)" ]]; then args+=(--core-roots '$(CORE_ROOTS)'); fi; \
	 python3 -m scripts.pfb.cli "$${args[@]}"

pfb-validate pfb-build pfb-use pfb-restart pfb-down pfb-verify: require-local-user
	@test -n "$(PFB)" || { echo 'PFB is required' >&2; exit 2; }
	@python3 -m scripts.pfb.cli "$(@:pfb-%=%)" --root "$(CURDIR)" --pfb "$(PFB)"

pfb-up: require-local-user
	@test -n "$(PFB)" || { echo 'PFB is required' >&2; exit 2; }
	@test "$(or $(PFB_SELECT),true)" = true || test "$(PFB_SELECT)" = false || { echo 'PFB_SELECT must be true or false' >&2; exit 2; }
	@python3 -m scripts.pfb.cli up --root "$(CURDIR)" --pfb "$(PFB)" --select "$(or $(PFB_SELECT),true)"

pfb-status: require-local-user
	@test -n "$(PFB)" || { echo 'PFB is required' >&2; exit 2; }
	@python3 -m scripts.pfb.cli status --root "$(CURDIR)" --pfb "$(PFB)" --format "$(or $(FORMAT),text)"

pfb-logs: require-local-user
	@test -n "$(PFB)" || { echo 'PFB is required' >&2; exit 2; }
	@python3 -m scripts.pfb.cli logs --root "$(CURDIR)" --pfb "$(PFB)" --service "$(or $(SERVICE),all)"

pfb-core-build: require-local-user
	@test -n "$(PFB)" && test -n "$(CORE)" || { echo 'PFB and CORE is required' >&2; exit 2; }
	@python3 -m scripts.pfb.cli core-build --root "$(CURDIR)" --pfb "$(PFB)" --core "$(CORE)"

pfb-provider-import: require-local-user
	@test -n "$(PFB)" && test -n "$(SOURCE_ROOT)" && test -n "$(CONFIRM)" || { echo 'PFB, SOURCE_ROOT and CONFIRM are required' >&2; exit 2; }
	@python3 -m scripts.pfb.cli provider-import --root "$(CURDIR)" --pfb "$(PFB)" --source-root "$(SOURCE_ROOT)" --confirm "$(CONFIRM)"

pfb-data-reset: require-local-user
	@test -n "$(PFB)" && test -n "$(CONFIRM)" || { echo 'PFB and CONFIRM are required' >&2; exit 2; }
	@python3 -m scripts.pfb.cli data-reset --root "$(CURDIR)" --pfb "$(PFB)" --confirm "$(CONFIRM)" $(if $(SOURCE_ROOT),--source-root "$(SOURCE_ROOT)")

pfb-migrate-storage pfb-remove pfb-destroy: require-local-user
	@test -n "$(PFB)" && test -n "$(CONFIRM)" || { echo 'PFB and CONFIRM are required' >&2; exit 2; }
	@python3 -m scripts.pfb.cli "$(@:pfb-%=%)" --root "$(CURDIR)" --pfb "$(PFB)" --confirm "$(CONFIRM)"

pfb-gateway-up pfb-gateway-down: require-local-user
	@python3 -m scripts.pfb.cli "$(@:pfb-%=%)" --root "$(CURDIR)"

build-backend-image: data-check prepare-node
	@PATH="$(NODE_HOME)/bin:$$PATH" scripts/build-image.sh backend "$(BACKEND_IMAGE):$(IMAGE_TAG)" "$(RETROM_DEPENDENCY_VERSIONS)" "$(RETROM_ACTIVE_EMULATORJS_VERSION)" "$(DOCKER)"

build-web-image: data-check prepare-node
	@PATH="$(NODE_HOME)/bin:$$PATH" scripts/build-image.sh web "$(WEB_IMAGE):$(IMAGE_TAG)" "$(RETROM_DEPENDENCY_VERSIONS)" "$(RETROM_ACTIVE_EMULATORJS_VERSION)" "$(DOCKER)"

build-images: build-backend-image build-web-image
	@set -euo pipefail; \
	 expected="$$(python3 scripts/image_input_digest.py)"; \
	 backend="$$( $(DOCKER) image inspect --format '{{ index .Config.Labels "io.retrom.image-input-sha256" }}' "$(BACKEND_IMAGE):$(IMAGE_TAG)" )"; \
	 web="$$( $(DOCKER) image inspect --format '{{ index .Config.Labels "io.retrom.image-input-sha256" }}' "$(WEB_IMAGE):$(IMAGE_TAG)" )"; \
	 [[ "$$backend" == "$$expected" && "$$web" == "$$expected" ]]

acceptance-prepare: prepare-postgres-tools prepare-go api-generate-go prepare-node
	@scripts/acceptance/run.sh prepare

acceptance-case: prepare-postgres-tools prepare-go api-generate-go prepare-node
	@test -n "$(CASE)" || { echo 'CASE is required' >&2; exit 2; }
	@NODE_HOME="$(NODE_HOME)" scripts/acceptance/run.sh case "$(CASE)"

acceptance-report:
	@scripts/acceptance/run.sh report

# Current Host byte transport checks and full product browser own Content I/O evidence.
.PHONY: content-io-host-check content-io-product-check
content-io-host-check: prepare-go api-generate-go
	@go test -race ./internal/storage ./internal/httpapi ./internal/runtimeclient

content-io-product-check: web-e2e

.PHONY: web-ui-check

.PHONY: prepare-postgres-tools
prepare-postgres-tools:
	@scripts/prepare-postgres-tools.sh
