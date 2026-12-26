package rooms

import (
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"

	"retrom/internal/model"
)

const (
	signalQueueSize        = 64
	CloseCodeReplaced      = 4001
	CloseCodeKicked        = 4002
	CloseCodeRoomClosed    = 4003
	seatReconnectGrace     = 120 * time.Second
	hostDisconnectGrace    = 120 * time.Second
	maxRoomInvitedCacheAge = 24 * time.Hour
)

type (
	WSMessage struct {
		Type          string               `json:"type"`
		Room          *model.Room          `json:"room,omitempty"`
		IceConfig     *model.RoomIceConfig `json:"iceConfig,omitempty"`
		FromUserID    string               `json:"fromUserId,omitempty"`
		ToUserID      string               `json:"toUserId,omitempty"`
		TargetUserID  string               `json:"targetUserId,omitempty"`
		PeerSessionID string               `json:"peerSessionId,omitempty"`
		Role          string               `json:"role,omitempty"`
		Payload       json.RawMessage      `json:"payload,omitempty"`
		Reason        string               `json:"reason,omitempty"`
	}
	Client struct {
		RoomID         string
		HostUserID     string
		UserID         string
		DisplayName    string
		ConnectionID   string
		Send           chan []byte
		closeFn        func(code int, reason string, notice []byte)
		lastActivityNs atomic.Int64
	}
	roomState struct {
		clients      map[string]*Client
		disconnected map[string]time.Time
		kicked       map[string]bool
		invited      map[string]time.Time
	}
	Hub struct {
		mu    sync.RWMutex
		rooms map[string]*roomState
		now   func() time.Time
	}
)

func NewHub(now func() time.Time) *Hub {
	if now == nil {
		now = time.Now
	}
	return &Hub{rooms: make(map[string]*roomState), now: now}
}

func (h *Hub) stateLocked(roomID string) *roomState {
	st, ok := h.rooms[roomID]
	if !ok {
		st = &roomState{
			clients:      make(map[string]*Client),
			disconnected: make(map[string]time.Time),
			kicked:       make(map[string]bool),
			invited:      make(map[string]time.Time),
		}
		h.rooms[roomID] = st
	}
	return st
}

func (h *Hub) AllowInviteAccess(roomID, userID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	st := h.stateLocked(roomID)
	st.invited[userID] = h.now()
}

func (h *Hub) HasInviteAccess(roomID, userID string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	st, ok := h.rooms[roomID]
	if !ok {
		return false
	}
	grantedAt, ok := st.invited[userID]
	return ok && h.now().Sub(grantedAt) <= maxRoomInvitedCacheAge
}

func (h *Hub) IsKicked(roomID, userID string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	st, ok := h.rooms[roomID]
	return ok && st.kicked[userID]
}

func (c *Client) TouchActivity(at time.Time) {
	c.lastActivityNs.Store(at.UnixNano())
}

func (c *Client) LastActivity() time.Time {
	ns := c.lastActivityNs.Load()
	if ns == 0 {
		return time.Time{}
	}
	return time.Unix(0, ns)
}

func (h *Hub) Register(client *Client, closeFn func(code int, reason string, notice []byte)) {
	client.closeFn = closeFn
	if client.lastActivityNs.Load() == 0 {
		client.TouchActivity(h.now())
	}
	var replaced *Client
	h.mu.Lock()
	st := h.stateLocked(client.RoomID)
	if old, exists := st.clients[client.UserID]; exists && old.ConnectionID != client.ConnectionID {
		replaced = old
	}
	st.clients[client.UserID] = client
	delete(st.disconnected, client.UserID)
	h.mu.Unlock()
	if replaced != nil && replaced.closeFn != nil {
		replaced.closeFn(CloseCodeReplaced, "REPLACED_BY_NEW_SESSION", nil)
	}
}

func (h *Hub) Unregister(client *Client) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	st, ok := h.rooms[client.RoomID]
	if !ok {
		return false
	}
	current, exists := st.clients[client.UserID]
	if !exists || current.ConnectionID != client.ConnectionID {
		return false
	}
	delete(st.clients, client.UserID)
	st.disconnected[client.UserID] = h.now()
	return true
}

func (h *Hub) Kick(roomID, userID string) {
	var target *Client
	h.mu.Lock()
	st := h.stateLocked(roomID)
	st.kicked[userID] = true
	delete(st.invited, userID)
	delete(st.disconnected, userID)
	if existing, ok := st.clients[userID]; ok {
		target = existing
		delete(st.clients, userID)
	}
	h.mu.Unlock()
	if target != nil && target.closeFn != nil {
		target.closeFn(CloseCodeKicked, "KICKED", nil)
	}
}

func (h *Hub) CloseRoom(roomID, reason string) {
	payload, _ := json.Marshal(WSMessage{Type: "room_closed", Reason: reason})
	var targets []*Client
	h.mu.Lock()
	if st, ok := h.rooms[roomID]; ok {
		for _, client := range st.clients {
			targets = append(targets, client)
		}
		delete(h.rooms, roomID)
	}
	h.mu.Unlock()
	for _, client := range targets {
		if client.closeFn != nil {
			client.closeFn(CloseCodeRoomClosed, reason, payload)
		} else {
			trySend(client, payload)
		}
	}
}

func (h *Hub) Broadcast(roomID string, msg WSMessage) {
	payload, err := json.Marshal(msg)
	if err != nil {
		return
	}
	h.mu.RLock()
	st, ok := h.rooms[roomID]
	if !ok {
		h.mu.RUnlock()
		return
	}
	targets := make([]*Client, 0, len(st.clients))
	for _, client := range st.clients {
		targets = append(targets, client)
	}
	h.mu.RUnlock()
	for _, client := range targets {
		trySend(client, payload)
	}
}

func (h *Hub) SendToUser(roomID, userID string, msg WSMessage) bool {
	payload, err := json.Marshal(msg)
	if err != nil {
		return false
	}
	h.mu.RLock()
	st, ok := h.rooms[roomID]
	var target *Client
	if ok {
		target = st.clients[userID]
	}
	h.mu.RUnlock()
	if target == nil {
		return false
	}
	return trySend(target, payload)
}

func (h *Hub) IsOnline(roomID, userID string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	st, ok := h.rooms[roomID]
	if !ok {
		return false
	}
	_, online := st.clients[userID]
	return online
}

func (h *Hub) LastActivity(roomID, userID string) (time.Time, bool) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	st, ok := h.rooms[roomID]
	if !ok {
		return time.Time{}, false
	}
	client, online := st.clients[userID]
	if !online {
		return time.Time{}, false
	}
	return client.LastActivity(), true
}

func (h *Hub) DisconnectedSince(roomID, userID string) (time.Time, bool) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	st, ok := h.rooms[roomID]
	if !ok {
		return time.Time{}, false
	}
	since, exists := st.disconnected[userID]
	return since, exists
}

func (h *Hub) ClearDisconnected(roomID, userID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if st, ok := h.rooms[roomID]; ok {
		delete(st.disconnected, userID)
	}
}

func (h *Hub) Enrich(room *model.Room) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	st := h.rooms[room.ID]
	seatByUser := make(map[string]int64, len(room.Seats.Ports))
	for i := range room.Seats.Ports {
		uid := room.Seats.Ports[i].UserID
		seatByUser[uid] = room.Seats.Ports[i].Port
		online := st != nil && st.clients[uid] != nil
		_, reconnecting := disconnectedInState(st, uid)
		room.Seats.Ports[i].Online = online
		room.Seats.Ports[i].Reconnecting = !online && reconnecting
	}
	members := make([]model.RoomMember, 0, len(room.Seats.Ports)+4)
	seen := make(map[string]bool, len(room.Seats.Ports)+4)
	for i := range room.Seats.Ports {
		seat := room.Seats.Ports[i]
		role := "player"
		if seat.UserID == room.HostUserID {
			role = "host"
		}
		port := seat.Port
		members = append(members, model.RoomMember{
			UserID:      seat.UserID,
			DisplayName: seat.DisplayName,
			Role:        role,
			Port:        &port,
			Online:      seat.Online,
		})
		seen[seat.UserID] = true
	}
	var spectators int64
	if st != nil {
		for uid, client := range st.clients {
			if seen[uid] {
				continue
			}
			role := "spectator"
			if uid == room.HostUserID {
				role = "host"
			} else {
				spectators++
			}
			members = append(members, model.RoomMember{
				UserID:      uid,
				DisplayName: client.DisplayName,
				Role:        role,
				Online:      true,
			})
		}
	}
	room.SpectatorCount = spectators
	room.Members = members
}

func disconnectedInState(st *roomState, userID string) (time.Time, bool) {
	if st == nil {
		return time.Time{}, false
	}
	since, ok := st.disconnected[userID]
	return since, ok
}

func trySend(client *Client, payload []byte) bool {
	select {
	case client.Send <- payload:
		return true
	default:
		return false
	}
}
