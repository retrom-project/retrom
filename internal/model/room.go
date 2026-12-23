package model

import (
	"encoding/json"
	"strings"
)

type (
	RoomSeat struct {
		Port         int64  `json:"port"`
		UserID       string `json:"userId"`
		DisplayName  string `json:"displayName,omitempty"`
		AssignedAtMs int64  `json:"assignedAtMs"`
		Online       bool   `json:"online"`
		Reconnecting bool   `json:"reconnecting"`
	}
	RoomSeats struct {
		Ports           []RoomSeat `json:"ports"`
		P1HandoffUserID *string    `json:"p1HandoffUserId"`
	}
	RoomMember struct {
		UserID      string `json:"userId"`
		DisplayName string `json:"displayName"`
		Role        string `json:"role"`
		Port        *int64 `json:"port"`
		Online      bool   `json:"online"`
	}
	RoomFrozenContext struct {
		ProviderID      string          `json:"providerId"`
		TargetID        string          `json:"targetId"`
		CoreFingerprint string          `json:"coreFingerprint"`
		ROMHash         string          `json:"romHash"`
		TargetOptions   json.RawMessage `json:"targetOptions"`
	}
	Room struct {
		ID              string            `json:"id"`
		InviteCode      string            `json:"inviteCode"`
		HostUserID      string            `json:"hostUserId"`
		HostDisplayName string            `json:"hostDisplayName"`
		HostRunID       string            `json:"hostRunId"`
		GameID          string            `json:"gameId"`
		GameTitle       string            `json:"gameTitle"`
		GameCoverURL    *string           `json:"gameCoverUrl"`
		DirectoryName   string            `json:"directoryName"`
		CoreID          string            `json:"coreId"`
		Mode            string            `json:"mode"`
		Visibility      string            `json:"visibility"`
		MaxPlayers      int64             `json:"maxPlayers"`
		Seats           RoomSeats         `json:"seats"`
		SpectatorCount  int64             `json:"spectatorCount"`
		Members         []RoomMember      `json:"members"`
		FrozenContext   RoomFrozenContext `json:"frozenContext"`
		Status          string            `json:"status"`
		Version         int64             `json:"version"`
		CreatedAtMs     int64             `json:"createdAtMs"`
		UpdatedAtMs     int64             `json:"updatedAtMs"`
		ClosedAtMs      *int64            `json:"closedAtMs"`
	}
	CreateRoomInput struct {
		RunID      string `json:"runId"`
		Visibility string `json:"visibility"`
		MaxPlayers int64  `json:"maxPlayers"`
	}
	JoinRoomByCodeInput struct {
		InviteCode string `json:"inviteCode"`
	}
	UpdateRoomInput struct {
		Version      int64   `json:"version"`
		Action       string  `json:"action"`
		Visibility   *string `json:"visibility,omitempty"`
		Port         *int64  `json:"port,omitempty"`
		TargetUserID *string `json:"targetUserId,omitempty"`
	}
	IceServer struct {
		URLs       []string `json:"urls"`
		Username   string   `json:"username,omitempty"`
		Credential string   `json:"credential,omitempty"`
	}
	RoomIceConfig struct {
		IceServers  []IceServer `json:"iceServers"`
		ExpiresAtMs int64       `json:"expiresAtMs"`
	}
)

const (
	RoomModeRemotePlay     = "remote_play"
	RoomVisibilityFriends  = "friends"
	RoomVisibilityInvite   = "invite_only"
	RoomStatusOpen         = "open"
	RoomStatusClosed       = "closed"
	RoomActionVisibility   = "set_visibility"
	RoomActionClaimSeat    = "claim_seat"
	RoomActionLeaveSeat    = "leave_seat"
	RoomActionAssignSeat   = "assign_seat"
	RoomActionClearSeat    = "clear_seat"
	RoomActionSetP1Handoff = "set_p1_handoff"
	RoomActionKickUser     = "kick_user"
	RoomMaxPlayersLimit    = 4
	RoomInviteCodeLength   = 8
	RoomDefaultMaxPlayers  = 4
)

func ValidRoomVisibility(value string) bool {
	return value == RoomVisibilityFriends || value == RoomVisibilityInvite
}

func NormalizeInviteCode(code string) string {
	return strings.ToUpper(strings.TrimSpace(code))
}

func ValidInviteCode(code string) bool {
	normalized := NormalizeInviteCode(code)
	if len(normalized) != RoomInviteCodeLength {
		return false
	}
	for i := range len(normalized) {
		ch := normalized[i]
		isDigit := ch >= '2' && ch <= '9'
		isUpper := ch >= 'A' && ch <= 'Z' && ch != 'I' && ch != 'L' && ch != 'O'
		if !isDigit && !isUpper {
			return false
		}
	}
	return true
}

func (s *RoomSeats) FindPort(port int64) int {
	for i := range s.Ports {
		if s.Ports[i].Port == port {
			return i
		}
	}
	return -1
}

func (s *RoomSeats) FindUser(userID string) int {
	for i := range s.Ports {
		if s.Ports[i].UserID == userID {
			return i
		}
	}
	return -1
}

func (s *RoomSeats) HasUser(userID string) bool {
	return s.FindUser(userID) >= 0
}
