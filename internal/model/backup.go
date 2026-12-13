package model

// BackupFileRef describes an active durable payload referenced by PostgreSQL.
// SizeBytes is -1 when the table does not record an expected byte length (for example save screenshots).
type BackupFileRef struct {
	Table      string `json:"table"`
	RowID      string `json:"rowId"`
	Kind       string `json:"kind"`
	StorageKey string `json:"storageKey"`
	SizeBytes  int64  `json:"sizeBytes"`
	SHA256     string `json:"sha256,omitempty"`
}
