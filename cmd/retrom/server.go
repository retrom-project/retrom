package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"retrom/internal/authn"
	"retrom/internal/httpapi"
	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/runtimeclient"
	"retrom/internal/service/accounts"
	"retrom/internal/service/applogs"
	"retrom/internal/service/backup"
	"retrom/internal/service/bios"
	"retrom/internal/service/directory"
	"retrom/internal/service/favorites"
	"retrom/internal/service/files"
	"retrom/internal/service/home"
	"retrom/internal/service/inputprofiles"
	"retrom/internal/service/library"
	"retrom/internal/service/recent"
	"retrom/internal/service/rooms"
	"retrom/internal/service/runs"
	"retrom/internal/service/saves"
	"retrom/internal/service/scans"
	"retrom/internal/service/search"
	"retrom/internal/service/tags"
	"retrom/internal/storage"
	"retrom/internal/temporary"
)

func run(ctx context.Context) error {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	repository, err := openRepository(ctx)
	if err != nil {
		return err
	}
	defer repository.Close()
	blocklist, err := authn.LoadBlocklist(environment("RETROM_DEPENDENCY_ROOT", "data"))
	if err != nil {
		return fmt.Errorf("load password blocklist: %w", err)
	}
	redisClient, err := temporary.New(environment("RETROM_REDIS_ADDR", "127.0.0.1:6379"),
		"retrom:"+environment("RETROM_PFB_ID", "development")+":")
	if err != nil {
		return fmt.Errorf("initialize temporary store: %w", err)
	}
	defer func() {
		if closeErr := redisClient.Close(); closeErr != nil {
			slog.Error("close Redis", "error", closeErr)
		}
	}()
	mode := environment("RETROM_MODE", "release")
	service := &accounts.Service{
		Repository: repository, Redis: redisClient,
		Hasher: authn.NewPasswordHasher(), Blocklist: blocklist, Now: time.Now,
		DisableRateLimit: disableRateLimitForMode(mode),
	}

	if strings.TrimSpace(mode) == "test" {
		if err = service.BootstrapTest(ctx); err != nil {
			return fmt.Errorf("bootstrap test account: %w", err)
		}
	}
	dataRoot := environment("RETROM_DATA_DIR", ".pfb/workspace/data")
	managed, err := storage.Open(dataRoot)
	if err != nil {
		return fmt.Errorf("initialize managed storage: %w", err)
	}
	defer func() {
		if closeErr := managed.Close(); closeErr != nil {
			slog.Error("close managed storage", "error", closeErr)
		}
	}()
	providerRoot := environment("RETROM_PROVIDER_ROOT", ".pfb/workspace/providers")
	openOptions, err := synchronizeProviders(ctx, providerRoot)
	if err != nil {
		return err
	}
	runtime,
		err := runtimeclient.Open(ctx,
		environment("RETROM_RUNTIME_ROOT",
			"../retrom-runtime"),
		environment("RETROM_NODE",
			"node"),
		providerRoot, openOptions...)
	if err != nil {
		return fmt.Errorf("initialize runtime facts: %w", err)
	}
	defer runtime.Close()
	pruneCompressedProviders(providerRoot, runtime.ActiveAssetDigests())
	runtime.Locate = managed.Absolute
	origin := environment("RETROM_PUBLIC_ORIGIN", "http://localhost:4000")
	service.LinkKey, err = linkKey(dataRoot)
	if err != nil {
		return err
	}
	service.PublicOrigin = origin
	runService, saveService, roomService, scanService, err := openCoreServices(
		ctx, dataRoot, mode, origin, repository, runtime, managed, redisClient,
	)
	if err != nil {
		return err
	}
	var background sync.WaitGroup
	background.Add(3)
	go func() { defer background.Done(); roomService.RunCleanup(ctx) }()
	go func() { defer background.Done(); saveService.RunUploadCleanup(ctx) }()
	go func() { defer background.Done(); scanService.RunUploadCleanup(ctx) }()
	appLogService := &applogs.Service{Repository: repository, Now: time.Now}
	searchManager, backupManager, err := startBackgroundManagers(
		ctx, &background, repository, managed, redisClient, scanService, appLogService, mode,
	)
	if err != nil {
		return err
	}
	defer func() { stop(); background.Wait(); backupManager.Wait(); searchManager.Wait() }()
	transport := buildTransport(
		repository, service, managed, runtime, runService, roomService, saveService, scanService,
		searchManager, backupManager, appLogService,
	)
	defer func() { stop(); scanService.Wait() }()
	cleaner := &files.Service{Repository: repository, Storage: managed, Now: time.Now, Grace: 24 * time.Hour}
	drained := make(chan struct{})
	go func() { defer close(drained); cleaner.Run(ctx) }()
	defer func() { stop(); <-drained }()
	handler, err := transport.Handler()
	if err != nil {
		return fmt.Errorf("initialize HTTP contract: %w", err)
	}
	server := &http.Server{
		Addr: environment("RETROM_HTTP_ADDR", "127.0.0.1:8080"), Handler: handler,
		BaseContext: func(net.Listener) context.Context { return ctx },
		ReadTimeout: 10 * time.Minute, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 90 * time.Second,
	}
	return serve(ctx, server)
}

func buildTransport(
	repository *persistence.Repository,
	accountService *accounts.Service,
	managed *storage.Store,
	runtime *runtimeclient.Client,
	runService *runs.Service,
	roomService *rooms.Service,
	saveService *saves.Service,
	scanService *scans.Service,
	searchManager *search.Manager,
	backupManager *backup.Manager,
	appLogService *applogs.Service,
) *httpapi.Server {
	onGameChange := func(ctx context.Context, gameIDs ...string) {
		if err := searchManager.NotifyGames(ctx, gameIDs...); err != nil {
			slog.Warn("refresh search snapshot after game change failed", "error", err)
		}
	}
	onCatalogChange := func(ctx context.Context) {
		if err := searchManager.NotifyFullRefresh(ctx); err != nil {
			slog.Warn("refresh search snapshot after catalog change failed", "error", err)
		}
	}
	return &httpapi.Server{
		Accounts: accountService, Origin: environment("RETROM_PUBLIC_ORIGIN", "http://localhost:4000"),
		CookieName: "retrom_session",
		Runtime:    runtime, Storage: managed, Sources: storage.Sources{},
		WebRoot: environment("RETROM_WEB_ROOT", "web"),
		Directory: &directory.Service{
			Repository: repository, Catalog: runtime.GetCatalog, Now: time.Now, OnCatalogChange: onCatalogChange,
		},
		Library: &library.Service{
			Repository: repository, Storage: managed, Runtime: runtime,
			ValidateConfig: runtime.Validate, Now: time.Now, OnGameChange: onGameChange,
		},
		Tags:      &tags.Service{Repository: repository, Now: time.Now, OnCatalogChange: onCatalogChange},
		Favorites: &favorites.Service{Repository: repository, Now: time.Now},
		InputProfiles: &inputprofiles.Service{
			Repository: repository, Catalog: runtime.GetCatalog, Now: time.Now,
		},
		Recent: &recent.Service{Repository: repository}, Runs: runService, Rooms: roomService, Saves: saveService,
		Bios:    &bios.Service{Repository: repository, Runtime: runtime, Storage: managed, Now: time.Now},
		Scans:   scanService,
		Search:  searchManager,
		Backup:  backupManager,
		AppLogs: appLogService,
		Home:    &home.Service{Repository: repository, Saves: saveService},
	}
}

func serve(ctx context.Context, server *http.Server) error {
	stopped := make(chan error, 1)
	go func() { stopped <- server.ListenAndServe() }()
	select {
	case err := <-stopped:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("serve HTTP: %w", err)
	case <-ctx.Done():
		deadline, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		if err := server.Shutdown(deadline); err != nil {
			return fmt.Errorf("shutdown HTTP: %w", err)
		}
		return nil
	}
}

func environment(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func disableRateLimitForMode(mode string) bool {
	normalized := strings.TrimSpace(mode)
	return normalized != "" && normalized != "release"
}

func iceConfigFromEnv() rooms.IceConfigProvider {
	ttlSeconds := 600
	if raw := strings.TrimSpace(os.Getenv("RETROM_WEBRTC_TURN_TTL_SECONDS")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed >= 60 && parsed <= 86400 {
			ttlSeconds = parsed
		}
	}
	return rooms.IceConfigProvider{
		StunURLs:   rooms.ParseCSVURLs(environment("RETROM_WEBRTC_STUN_URLS", "stun:stun.l.google.com:19302")),
		TurnURLs:   rooms.ParseCSVURLs(os.Getenv("RETROM_WEBRTC_TURN_URLS")),
		TurnSecret: strings.TrimSpace(os.Getenv("RETROM_WEBRTC_TURN_SECRET")),
		TurnTTL:    time.Duration(ttlSeconds) * time.Second,
	}
}

func openRepository(ctx context.Context) (*persistence.Repository, error) {
	repository, err := persistence.Open(ctx, os.Getenv("RETROM_DATABASE_URL"))
	if err != nil {
		return nil, fmt.Errorf("initialize database: %w", err)
	}
	if err = repository.Migrate(ctx); err != nil {
		repository.Close()
		return nil, fmt.Errorf("initialize schema: %w", err)
	}
	// Writes keep title order current; this only finds games after an upgrade or a restored backup.
	refreshed, err := repository.RefreshTitleOrder(ctx)
	if err != nil {
		repository.Close()
		return nil, fmt.Errorf("refresh title order: %w", err)
	}
	if refreshed > 0 {
		slog.Info("Title order refreshed", "games", refreshed)
	}
	return repository, nil
}

func openCoreServices(
	ctx context.Context, dataRoot, mode, origin string, repository *persistence.Repository,
	runtime *runtimeclient.Client, managed *storage.Store, redisClient *temporary.Redis,
) (*runs.Service, *saves.Service, *rooms.Service, *scans.Service, error) {
	runService := &runs.Service{
		Storage:    managed,
		Repository: repository,
		Runtime:    runtime,
		Redis:      redisClient,
		Now:        time.Now,
		Origin:     origin,
		IsolationTemplate: environment("RETROM_RPG_RUNTIME_ORIGIN_TEMPLATE",
			"http://{runId}.rpg.localhost:4000"),
	}
	saveService, err := openSaveService(dataRoot, repository, runService, managed, redisClient)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	roomService := &rooms.Service{
		Repository:       repository,
		Runs:             runService,
		Redis:            redisClient,
		Hub:              rooms.NewHub(time.Now),
		Ice:              iceConfigFromEnv(),
		Now:              time.Now,
		DisableRateLimit: disableRateLimitForMode(mode),
	}
	scanService, err := openScanService(ctx, dataRoot, repository, runtime, managed, redisClient)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	return runService, saveService, roomService, scanService, nil
}

func openSaveService(
	dataRoot string, repository *persistence.Repository, runService *runs.Service,
	managed *storage.Store, redisClient saves.Temporary,
) (*saves.Service, error) {
	saveUploads, err := storage.OpenSaveUploads(dataRoot + "/work/save-uploads")
	if err != nil {
		return nil, fmt.Errorf("initialize save upload staging: %w", err)
	}
	return &saves.Service{
		Repository: repository,
		Runs:       runService,
		Storage:    managed,
		Uploads:    saveUploads,
		Redis:      redisClient,
		Now:        time.Now,
	}, nil
}

func openScanService(ctx context.Context, dataRoot string, repository *persistence.Repository,
	runtime *runtimeclient.Client, managed *storage.Store, redisClient scans.Temporary,
) (*scans.Service, error) {
	if err := repository.InterruptScans(ctx, time.Now().UnixMilli()); err != nil {
		return nil, fmt.Errorf("interrupt old scans: %w", err)
	}
	uploads, err := storage.OpenUploads(dataRoot + "/work/uploads")
	if err != nil {
		return nil, fmt.Errorf("initialize upload staging: %w", err)
	}
	return &scans.Service{
		Repository: repository,
		Runtime:    runtime,
		Storage:    managed,
		Sources:    storage.Sources{},
		Uploads:    uploads,
		Redis:      redisClient,
		Now:        time.Now,
		Context:    ctx,
	}, nil
}

func startBackgroundManagers(
	ctx context.Context,
	background *sync.WaitGroup,
	repo *persistence.Repository,
	managed *storage.Store,
	redisClient *temporary.Redis,
	scanService *scans.Service,
	appLogService *applogs.Service,
	mode string,
) (*search.Manager, *backup.Manager, error) {
	searchManager, err := startSearchManager(ctx, background, repo, redisClient, appLogService, mode)
	if err != nil {
		return nil, nil, err
	}
	backupManager, err := startBackupManager(
		ctx, background, repo, managed, scanService, appLogService, searchManager,
	)
	if err != nil {
		return nil, nil, err
	}
	return searchManager, backupManager, nil
}

func startSearchManager(ctx context.Context, background *sync.WaitGroup,
	repo *persistence.Repository, redisClient *temporary.Redis,
	appLogService *applogs.Service, mode string,
) (*search.Manager, error) {
	mgr := search.NewManager(repo, redisClient, appLogService, time.Now, disableRateLimitForMode(mode))
	if err := mgr.LoadPersistedState(ctx); err != nil {
		return nil, fmt.Errorf("initialize search catalog: %w", err)
	}
	background.Add(1)
	go func() { defer background.Done(); mgr.Run(ctx) }()
	return mgr, nil
}

func startBackupManager(ctx context.Context, background *sync.WaitGroup,
	repo *persistence.Repository, managed *storage.Store, scanService *scans.Service,
	appLogService *applogs.Service, searchManager *search.Manager,
) (*backup.Manager, error) {
	mgr, err := openBackupManager(ctx, repo, managed, appLogService)
	if err != nil {
		return nil, err
	}
	mgr.OnLibraryRestored = func(restoreCtx context.Context) {
		if refreshErr := searchManager.NotifyFullRefresh(restoreCtx); refreshErr != nil {
			slog.Warn("refresh search snapshot after backup restore failed", "error", refreshErr)
		}
	}
	scanService.OnLibraryChange = mgr.Notify
	background.Add(1)
	go func() { defer background.Done(); mgr.Run(ctx) }()
	return mgr, nil
}

func openBackupManager(ctx context.Context, repo *persistence.Repository, managed *storage.Store,
	appLogService *applogs.Service,
) (*backup.Manager, error) {
	mgr := backup.NewManager(model.BackupConfig{}, repo, managed, nil, time.Now)
	mgr.BaseCtx = ctx
	mgr.Logs = appLogService
	if err := mgr.LoadPersistedConfig(ctx); err != nil {
		return nil, fmt.Errorf("load persisted backup config: %w", err)
	}
	if err := mgr.RecoverPersistedTask(ctx); err != nil {
		return nil, fmt.Errorf("recover persisted backup task: %w", err)
	}
	return mgr, nil
}
