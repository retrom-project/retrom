package rooms

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
)

func TestIceConfigProviderBuildHMAC(t *testing.T) {
	now := time.Unix(1700000000, 0)
	provider := IceConfigProvider{
		StunURLs:   []string{"stun:stun.example.com:3478"},
		TurnURLs:   []string{"turn:turn-cn.example.com:3478?transport=udp", "turns:turn-cn.example.com:443?transport=tcp"},
		TurnSecret: "super-secret-turn-key",
		TurnTTL:    600 * time.Second,
	}
	userID := uuid.NewString()
	cfg := provider.Build(userID, now)
	if len(cfg.IceServers) != 2 {
		t.Fatalf("expected 2 ice servers, got %d", len(cfg.IceServers))
	}
	turn := cfg.IceServers[1]
	expectedUsername := "1700000600:" + userID
	if turn.Username != expectedUsername {
		t.Fatalf("username=%q want=%q", turn.Username, expectedUsername)
	}
	mac := hmac.New(sha1.New, []byte("super-secret-turn-key"))
	_, _ = mac.Write([]byte(expectedUsername))
	expectedCred := base64.StdEncoding.EncodeToString(mac.Sum(nil))
	if turn.Credential != expectedCred {
		t.Fatalf("credential mismatch")
	}
}

func TestHubReconnectionAndReplacement(t *testing.T) {
	now := time.Unix(1700000000, 0)
	hub := NewHub(func() time.Time { return now })
	roomID := uuid.NewString()
	hostID := uuid.NewString()
	guestID := uuid.NewString()

	var replacedCode int
	c1 := &Client{RoomID: roomID, UserID: guestID, DisplayName: "Guest", ConnectionID: "conn-1", Send: make(chan []byte, 4)}
	hub.Register(c1, func(code int, _ string, _ []byte) { replacedCode = code })

	// Opening a second tab replaces the old connection cleanly.
	c2 := &Client{RoomID: roomID, UserID: guestID, DisplayName: "Guest", ConnectionID: "conn-2", Send: make(chan []byte, 4)}
	hub.Register(c2, func(int, string, []byte) {})
	if replacedCode != CloseCodeReplaced {
		t.Fatalf("expected CloseCodeReplaced (%d), got %d", CloseCodeReplaced, replacedCode)
	}

	// Unregistering stale connection does not affect active connection.
	if hub.Unregister(c1) {
		t.Fatalf("stale unregister must return false")
	}
	if !hub.IsOnline(roomID, guestID) {
		t.Fatalf("guest should remain online")
	}

	// Disconnecting active connection marks seat as reconnecting.
	if !hub.Unregister(c2) {
		t.Fatalf("active unregister must return true")
	}
	room := model.Room{
		ID:         roomID,
		HostUserID: hostID,
		Seats: model.RoomSeats{
			Ports: []model.RoomSeat{
				{Port: 0, UserID: hostID, DisplayName: "Host"},
				{Port: 1, UserID: guestID, DisplayName: "Guest"},
			},
		},
	}
	hub.Enrich(&room)
	if room.Seats.Ports[1].Online || !room.Seats.Ports[1].Reconnecting {
		t.Fatalf("expected P2 seat offline+reconnecting, got %+v", room.Seats.Ports[1])
	}

	// Reconnecting clears reconnecting flag.
	c3 := &Client{RoomID: roomID, UserID: guestID, DisplayName: "Guest", ConnectionID: "conn-3", Send: make(chan []byte, 4)}
	hub.Register(c3, func(int, string, []byte) {})
	hub.Enrich(&room)
	if !room.Seats.Ports[1].Online || room.Seats.Ports[1].Reconnecting {
		t.Fatalf("expected P2 seat online after reconnect, got %+v", room.Seats.Ports[1])
	}
}

func TestApplyRoomActionsAndSeatCAS(t *testing.T) {
	hostID := uuid.NewString()
	guest1 := uuid.NewString()
	guest2 := uuid.NewString()
	room := model.Room{
		ID:         uuid.NewString(),
		HostUserID: hostID,
		Visibility: model.RoomVisibilityFriends,
		MaxPlayers: 4,
		Seats: model.RoomSeats{
			Ports: []model.RoomSeat{{Port: 0, UserID: hostID, AssignedAtMs: 1000}},
		},
	}

	// Guest1 claims port 1
	p1 := int64(1)
	_, seats, _, err := applyRoomAction(room, guest1, model.UpdateRoomInput{
		Version: 1, Action: model.RoomActionClaimSeat, Port: &p1,
	}, 2000)
	if err != nil || len(seats.Ports) != 2 || seats.Ports[1].UserID != guest1 {
		t.Fatalf("claim seat failed: seats=%+v err=%v", seats, err)
	}
	room.Seats = seats

	// Guest2 claiming occupied port 1 returns ErrConflict
	if _, _, _, err = applyRoomAction(room, guest2, model.UpdateRoomInput{
		Version: 2, Action: model.RoomActionClaimSeat, Port: &p1,
	}, 3000); !errors.Is(err, model.ErrConflict) {
		t.Fatalf("expected ErrConflict, got %v", err)
	}

	// Non-host cannot hand off P1
	if _, _, _, err = applyRoomAction(room, guest1, model.UpdateRoomInput{
		Version: 2, Action: model.RoomActionSetP1Handoff, TargetUserID: &guest1,
	}, 3000); !errors.Is(err, model.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for guest handoff, got %v", err)
	}
}

func TestP1HandoffLeaveSeatAndKick(t *testing.T) {
	hostID := uuid.NewString()
	guest1 := uuid.NewString()
	room := model.Room{
		ID:         uuid.NewString(),
		HostUserID: hostID,
		Visibility: model.RoomVisibilityFriends,
		MaxPlayers: 4,
		Seats: model.RoomSeats{
			Ports: []model.RoomSeat{
				{Port: 0, UserID: hostID, AssignedAtMs: 1000},
				{Port: 1, UserID: guest1, AssignedAtMs: 2000},
			},
		},
	}

	// Host hands off P1 to guest1; guest1 leaving 2P preserves P1 handoff, kicking clears both
	_, seats, _, err := applyRoomAction(room, hostID, model.UpdateRoomInput{
		Version: 2, Action: model.RoomActionSetP1Handoff, TargetUserID: &guest1,
	}, 3000)
	if err != nil || seats.P1HandoffUserID == nil || *seats.P1HandoffUserID != guest1 {
		t.Fatalf("handoff failed: seats=%+v err=%v", seats, err)
	}
	room.Seats = seats

	_, seats, _, err = applyRoomAction(room, guest1, model.UpdateRoomInput{
		Version: 3, Action: model.RoomActionLeaveSeat,
	}, 3500)
	if err != nil || seats.HasUser(guest1) || seats.P1HandoffUserID == nil || *seats.P1HandoffUserID != guest1 {
		t.Fatalf("leave_seat should preserve P1 handoff: seats=%+v err=%v", seats, err)
	}
	room.Seats = seats

	_, seats, kicked, err := applyRoomAction(room, hostID, model.UpdateRoomInput{
		Version: 4, Action: model.RoomActionKickUser, TargetUserID: &guest1,
	}, 4000)
	if err != nil || kicked != guest1 || seats.HasUser(guest1) || seats.P1HandoffUserID != nil {
		t.Fatalf("kick failed: seats=%+v kicked=%q err=%v", seats, kicked, err)
	}
}

func TestExtractMultiplayerMaxPorts(t *testing.T) {
	valid := json.RawMessage(`{"runtime":{"capabilities":{"multiplayer":{"maxPorts":4,"mediaStream":true,"remoteInput":true,"rollback":false}}}}`)
	maxPorts, err := extractMultiplayerMaxPorts(valid)
	if err != nil || maxPorts != 4 {
		t.Fatalf("maxPorts=%d err=%v", maxPorts, err)
	}
	unsupported := json.RawMessage(`{"runtime":{"capabilities":{}}}`)
	if _, err = extractMultiplayerMaxPorts(unsupported); !errors.Is(err, model.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for unsupported target, got %v", err)
	}
}

func TestHandleSignalBlocksGuestToGuestRelayAndCloseRoomDeliversNotice(t *testing.T) {
	now := time.Unix(1700000000, 0)
	hub := NewHub(func() time.Time { return now })
	svc := &Service{Hub: hub, Now: func() time.Time { return now }}
	roomID := uuid.NewString()
	hostID := uuid.NewString()
	guestA := uuid.NewString()
	guestB := uuid.NewString()
	sessionID := uuid.NewString()

	hostClient := &Client{RoomID: roomID, HostUserID: hostID, UserID: hostID, ConnectionID: "h1", Send: make(chan []byte, 4)}
	clientA := &Client{RoomID: roomID, HostUserID: hostID, UserID: guestA, ConnectionID: "a1", Send: make(chan []byte, 4)}
	clientB := &Client{RoomID: roomID, HostUserID: hostID, UserID: guestB, ConnectionID: "b1", Send: make(chan []byte, 4)}
	var closedCode int
	var closedNotice []byte
	hub.Register(hostClient, func(int, string, []byte) {})
	hub.Register(clientA, func(int, string, []byte) {})
	hub.Register(clientB, func(code int, _ string, notice []byte) {
		closedCode = code
		closedNotice = notice
	})

	// Guest A cannot relay RTC signals to Guest B.
	svc.HandleSignal(t.Context(), clientA, WSMessage{
		Type: "rtc_offer", ToUserID: guestB, PeerSessionID: sessionID, Payload: json.RawMessage(`{}`),
	})
	if len(clientB.Send) != 0 {
		t.Fatalf("guest-to-guest signal must be dropped")
	}

	// Guest A can relay to Host.
	svc.HandleSignal(t.Context(), clientA, WSMessage{
		Type: "rtc_offer", ToUserID: hostID, PeerSessionID: sessionID, Payload: json.RawMessage(`{}`),
	})
	if len(hostClient.Send) != 1 {
		t.Fatalf("guest-to-host signal was not delivered")
	}

	// Host activity expiration fails hostAlive even if TCP socket stays half-open.
	staleNow := now.Add(hostDisconnectGrace + time.Second)
	if svc.hostAlive(t.Context(), persistence.RoomHostRow{
		ID: roomID, HostUserID: hostID, CreatedAtMs: now.UnixMilli(),
	}, staleNow) {
		t.Fatalf("half-open inactive host connection must time out")
	}

	// CloseRoom delivers room_closed payload alongside close callback.
	hub.CloseRoom(roomID, "HOST_CLOSED")
	if closedCode != CloseCodeRoomClosed || len(closedNotice) == 0 {
		t.Fatalf("close callback did not receive notice: code=%d notice=%q", closedCode, string(closedNotice))
	}
}
