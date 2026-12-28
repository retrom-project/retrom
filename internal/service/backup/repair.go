package backup

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"

	"github.com/google/uuid"

	"retrom/internal/model"
)

const maxRepairVerifyIssues = 500

// VerifyLocalRepair inspects all active library files (excluding saves and legacy origins)
// against managed/ and reports whether each missing or corrupted file has a synced S3 backup.
func (m *Manager) VerifyLocalRepair(ctx context.Context, verifySHA256 bool,
) (model.BackupRepairVerifyResult, error) {
	result := model.BackupRepairVerifyResult{
		VerifySHA256: verifySHA256,
		Items:        []model.BackupRepairMissingItem{},
	}
	if m.Repository == nil || m.Storage == nil {
		return result, model.ErrInvalid
	}
	root, err := os.OpenRoot(m.Storage.ManagedRoot())
	if err != nil {
		return result, fmt.Errorf("open managed root for repair verify: %w", err)
	}
	defer closeRoot(root)

	for _, table := range libraryBackupTables {
		if err = m.verifyRepairTable(ctx, root, table, verifySHA256, &result); err != nil {
			return result, err
		}
	}
	return result, nil
}

func (m *Manager) verifyRepairTable(ctx context.Context, root *os.Root, table string,
	verifySHA256 bool, result *model.BackupRepairVerifyResult,
) error {
	after := ""
	for {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("repair verify cancelled: %w", err)
		}
		refs, next, err := m.Repository.ActiveLibraryBackupReferences(ctx, table, after, verifyPageSize)
		if err != nil {
			return fmt.Errorf("list active library refs for repair: %w", err)
		}
		broken, checkErr := checkLocalRefs(ctx, root, refs, verifySHA256, result)
		if checkErr != nil {
			return checkErr
		}
		if err = m.attachRestorableFlags(ctx, broken, result); err != nil {
			return err
		}
		if next == "" {
			return nil
		}
		after = next
	}
}

func checkLocalRefs(ctx context.Context, root *os.Root, refs []model.BackupFileRef,
	verifySHA256 bool, result *model.BackupRepairVerifyResult,
) ([]model.BackupRepairMissingItem, error) {
	broken := make([]model.BackupRepairMissingItem, 0)
	for _, ref := range refs {
		if err := ctx.Err(); err != nil {
			return nil, fmt.Errorf("repair verify cancelled: %w", err)
		}
		result.CheckedFiles++
		reason, err := inspectLocalFile(ctx, root, ref, verifySHA256)
		if err != nil {
			return nil, err
		}
		if reason == "" {
			result.HealthyFiles++
			continue
		}
		if reason == "missing" {
			result.MissingFiles++
		} else {
			result.CorruptedFiles++
		}
		result.MissingBytes += ref.SizeBytes
		broken = append(broken, model.BackupRepairMissingItem{
			Category:    categoryForTable(ref.Table),
			SourceTable: ref.Table,
			RowID:       ref.RowID,
			OwnerID:     ref.OwnerID,
			DisplayName: ref.DisplayName,
			StorageKey:  ref.StorageKey,
			SizeBytes:   ref.SizeBytes,
			Reason:      reason,
		})
	}
	return broken, nil
}

func inspectLocalFile(ctx context.Context, root *os.Root, ref model.BackupFileRef,
	verifySHA256 bool,
) (string, error) {
	if !isDurableStorageKey(ref.StorageKey) {
		return "invalid_key", nil
	}
	info, err := root.Lstat(ref.StorageKey)
	if errors.Is(err, os.ErrNotExist) {
		return "missing", nil
	}
	if err != nil {
		return "", fmt.Errorf("stat %s: %w", ref.StorageKey, err)
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return "non_regular", nil
	}
	if info.Size() != ref.SizeBytes {
		return "size_mismatch", nil
	}
	if verifySHA256 && ref.SHA256 != "" {
		digest, hashErr := hashRootFile(ctx, root, ref.StorageKey)
		if hashErr != nil {
			return "", hashErr
		}
		if digest != ref.SHA256 {
			return "sha256_mismatch", nil
		}
	}
	return "", nil
}

func (m *Manager) attachRestorableFlags(ctx context.Context, broken []model.BackupRepairMissingItem,
	result *model.BackupRepairVerifyResult,
) error {
	if len(broken) == 0 {
		return nil
	}
	keys := make([]string, len(broken))
	for i, item := range broken {
		keys[i] = item.StorageKey
	}
	objs, err := m.Repository.GetBackupObjectsByKeys(ctx, keys)
	if err != nil {
		return fmt.Errorf("load backup metadata for repair verify: %w", err)
	}
	for _, item := range broken {
		obj, ok := objs[item.StorageKey]
		item.Restorable = m.Enabled() && ok && obj.Status == model.BackupStatusSynced &&
			obj.UploadedChunks == obj.ChunkCount && obj.KeyID == m.Config.KeyID
		if item.Restorable {
			result.RestorableFiles++
		}
		if len(result.Items) >= maxRepairVerifyIssues {
			result.Truncated = true
			continue
		}
		result.Items = append(result.Items, item)
	}
	return nil
}

// StartRepair asynchronously restores all missing or corrupted local library files from S3.
func (m *Manager) StartRepair(ctx context.Context, verifySHA256 bool) error {
	if !m.Enabled() {
		return fmt.Errorf("start repair: %w", ErrBackupDisabled)
	}
	jobID := uuid.NewString()
	runCtx, cancel := m.detachedTaskContext(ctx)
	rec := model.BackupTaskRecord{
		JobID:        jobID,
		VerifySHA256: verifySHA256,
		State:        model.BackupTaskState{Kind: model.BackupTaskKindRepair},
	}
	if err := m.beginTaskWithRecord(ctx, rec, cancel); err != nil {
		cancel()
		return err
	}
	m.backgroundWg.Add(1)
	go func() {
		defer m.backgroundWg.Done()
		defer cancel()
		err := m.executeRepair(runCtx, jobID, verifySHA256)
		m.finishTask(runCtx, err)
	}()
	return nil
}

// RunRepairSync executes local repair synchronously (for deterministic integration tests).
func (m *Manager) RunRepairSync(ctx context.Context, verifySHA256 bool) (model.BackupTaskState, error) {
	if !m.Enabled() {
		return model.BackupTaskState{}, fmt.Errorf("sync repair: %w", ErrBackupDisabled)
	}
	jobID := uuid.NewString()
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	rec := model.BackupTaskRecord{
		JobID:        jobID,
		VerifySHA256: verifySHA256,
		State:        model.BackupTaskState{Kind: model.BackupTaskKindRepair},
	}
	if err := m.beginTaskWithRecord(ctx, rec, cancel); err != nil {
		return model.BackupTaskState{}, err
	}
	execErr := m.executeRepair(runCtx, jobID, verifySHA256)
	m.finishTask(runCtx, execErr)
	m.mu.Lock()
	state := cloneTaskState(m.task)
	m.mu.Unlock()
	return state, execErr
}

func (m *Manager) executeRepair(ctx context.Context, jobID string, verifySHA256 bool) error {
	root, err := os.OpenRoot(m.Storage.ManagedRoot())
	if err != nil {
		return fmt.Errorf("open managed root for repair: %w", err)
	}
	defer closeRoot(root)

	allBroken, totalBytes, err := m.collectAllBrokenForRepair(ctx, root, verifySHA256)
	if err != nil {
		return err
	}
	m.updateTaskAndPersist(ctx, func(s *model.BackupTaskState) {
		s.TotalItems = int64(len(allBroken))
		s.TotalBytes = totalBytes
		s.CompletedItems = 0
		s.SkippedItems = 0
		s.ProcessedBytes = 0
	}, true)
	for _, item := range allBroken {
		if err = ctx.Err(); err != nil {
			return fmt.Errorf("repair cancelled: %w", err)
		}
		if err = m.repairOneItem(ctx, jobID, item); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) collectAllBrokenForRepair(ctx context.Context, root *os.Root,
	verifySHA256 bool,
) ([]model.BackupRepairMissingItem, int64, error) {
	var all []model.BackupRepairMissingItem
	var totalBytes int64
	dummy := &model.BackupRepairVerifyResult{}
	for _, table := range libraryBackupTables {
		after := ""
		for {
			refs, next, err := m.Repository.ActiveLibraryBackupReferences(ctx, table, after, verifyPageSize)
			if err != nil {
				return nil, 0, fmt.Errorf("scan library refs for repair: %w", err)
			}
			broken, checkErr := checkLocalRefs(ctx, root, refs, verifySHA256, dummy)
			if checkErr != nil {
				return nil, 0, checkErr
			}
			for _, item := range broken {
				totalBytes += item.SizeBytes
				all = append(all, item)
			}
			if next == "" {
				break
			}
			after = next
		}
	}
	return all, totalBytes, nil
}

func (m *Manager) lookupSyncedBackupObject(ctx context.Context, storageKey string) (model.BackupObject, bool) {
	obj, err := m.Repository.GetBackupObject(ctx, storageKey)
	if err != nil {
		return model.BackupObject{}, false
	}
	if obj.Status != model.BackupStatusSynced || obj.UploadedChunks != obj.ChunkCount {
		return model.BackupObject{}, false
	}
	return obj, true
}

func (m *Manager) repairOneItem(ctx context.Context, jobID string, item model.BackupRepairMissingItem) error {
	m.updateTask(func(s *model.BackupTaskState) {
		s.CurrentItem = item.DisplayName
		s.CurrentFile = item.StorageKey
	})
	obj, ok := m.lookupSyncedBackupObject(ctx, item.StorageKey)
	if !ok {
		m.appendTaskFailure(ctx, model.BackupTaskIssue{
			Category: item.Category, ItemID: item.OwnerID, DisplayName: item.DisplayName,
			StorageKey: item.StorageKey, SourceTable: item.SourceTable, RowID: item.RowID,
			Reason: "no_synced_backup", Detail: "S3 备份表中无完整已同步记录",
		})
		return nil
	}
	chunks, err := m.Repository.ListBackupObjectChunks(ctx, item.StorageKey)
	if err != nil {
		return fmt.Errorf("load repair chunks for %s: %w", item.StorageKey, err)
	}
	ref := model.SnapshotBackupRef{
		StorageKey:       obj.StorageKey,
		SourceTable:      obj.SourceTable,
		OwnerID:          obj.OwnerID,
		DisplayName:      obj.DisplayName,
		PlainSizeBytes:   obj.PlainSizeBytes,
		PlainSHA256:      obj.PlainSHA256,
		ChunkSizeBytes:   obj.ChunkSizeBytes,
		ChunkCount:       obj.ChunkCount,
		EncryptionScheme: obj.EncryptionScheme,
		KeyID:            obj.KeyID,
		WrappedDEK:       base64.StdEncoding.EncodeToString(obj.WrappedDEK),
		RemotePrefix:     obj.RemotePrefix,
		Chunks:           chunks,
	}
	staged, dlErr := m.downloadBackupRefToStage(ctx, jobID, ref)
	if dlErr != nil {
		if m.isCancelled(ctx, dlErr) {
			return dlErr
		}
		m.appendTaskFailure(ctx, model.BackupTaskIssue{
			Category: item.Category, ItemID: item.OwnerID, DisplayName: item.DisplayName,
			StorageKey: item.StorageKey, SourceTable: item.SourceTable, RowID: item.RowID,
			Reason: "download_failed", Detail: dlErr.Error(),
		})
		return nil
	}
	m.publishRepairedItem(ctx, item, staged)
	return nil
}

func (m *Manager) publishRepairedItem(ctx context.Context, item model.BackupRepairMissingItem, staged stagedDownload) {
	if pubErr := m.Storage.PublishAtKey(staged.stageKey, item.StorageKey); pubErr != nil {
		_ = os.RemoveAll(staged.stageDir)
		m.appendTaskFailure(ctx, model.BackupTaskIssue{
			Category: item.Category, ItemID: item.OwnerID, DisplayName: item.DisplayName,
			StorageKey: item.StorageKey, SourceTable: item.SourceTable, RowID: item.RowID,
			Reason: "publish_failed", Detail: pubErr.Error(),
		})
		return
	}
	_ = os.RemoveAll(staged.stageDir)
	m.updateTaskAndPersist(ctx, func(s *model.BackupTaskState) { s.CompletedItems++ }, true)
}

// ResolveRepairIssues applies explicit admin remediation actions for unrecoverable missing files.
func (m *Manager) ResolveRepairIssues(ctx context.Context, actions []model.BackupResolveAction,
) (model.BackupResolveResult, error) {
	if len(actions) == 0 || len(actions) > 200 {
		return model.BackupResolveResult{}, model.ErrInvalid
	}
	now := m.Now().UnixMilli()
	result := model.BackupResolveResult{Errors: []string{}}
	for _, action := range actions {
		if err := m.Repository.ResolveBrokenLibraryRef(ctx, action, now); err != nil {
			result.Errors = append(result.Errors, fmt.Sprintf("%s/%s: %v", action.SourceTable, action.RowID, err))
			continue
		}
		result.Resolved++
	}
	if result.Resolved > 0 {
		m.Notify()
	}
	return result, nil
}

func categoryForTable(table string) string {
	switch table {
	case "game_file_tab":
		return "game"
	case "game_media_tab":
		return "media"
	case "bios_file_tab":
		return "bios"
	case "game_translation_tab":
		return "translation"
	default:
		return "unknown"
	}
}
