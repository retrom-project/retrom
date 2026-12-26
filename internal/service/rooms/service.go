package rooms

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"time"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/service/runs"
	"retrom/internal/temporary"
)

const (
	inviteAlphabet         = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
	heartbeatTTL           = 35 * time.Second
	cleanupInterval        = 15 * time.Second
	closedRoomRetention    = 7 * 24 * time.Hour
	closedRoomCleanupBatch = 200
	joinCodeRateLimit      = 30
	createRoomRateLimit    = 30
)

type Service struct {
	Repository       *persistence.Repository
	Runs             *runs.Service
	Redis            *temporary.Redis
	Hub              *Hub
	Ice              IceConfigProvider
	Now              func() time.Time
	DisableRateLimit bool
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) Create(ctx context.Context, p model.Principal, input model.CreateRoomInput) (model.Room, error) {
	if !model.UUID(input.RunID) {
		return model.Room{}, invalidField("runId")
	}
	visibility := input.Visibility
	if visibility == "" {
		visibility = model.RoomVisibilityFriends
	}
	if !model.ValidRoomVisibility(visibility) {
		return model.Room{}, invalidField("visibility")
	}
	if err := s.limit(ctx, "room:create:"+p.User.ID, createRoomRateLimit); err != nil {
		return model.Room{}, err
	}
	runCtx, err := s.Runs.Get(ctx, p, input.RunID)
	if err != nil {
		return model.Room{}, fmt.Errorf("load host run: %w", err)
	}
	if runCtx.Run.Purpose != "play" {
		return model.Room{}, model.ErrForbidden
	}
	maxSupported, err := extractMultiplayerMaxPorts(runCtx.Run.Envelope)
	if err != nil {
		return model.Room{}, err
	}
	maxPlayers := input.MaxPlayers
	if maxPlayers == 0 {
		maxPlayers = maxSupported
	}
	if maxPlayers < 1 || maxPlayers > maxSupported || maxPlayers > model.RoomMaxPlayersLimit {
		return model.Room{}, invalidField("maxPlayers")
	}
	now := s.now()
	nowMs := now.UnixMilli()
	if err = s.reclaimStaleHostRoom(ctx, p, nowMs); err != nil {
		return model.Room{}, err
	}
	inviteCode, err := generateInviteCode()
	if err != nil {
		return model.Room{}, err
	}
	room := model.Room{
		ID:         uuid.NewString(),
		InviteCode: inviteCode,
		HostUserID: p.User.ID,
		HostRunID:  runCtx.Run.ID,
		GameID:     runCtx.Run.GameID,
		CoreID:     runCtx.Run.CoreID,
		Mode:       model.RoomModeRemotePlay,
		Visibility: visibility,
		MaxPlayers: maxPlayers,
		Seats: model.RoomSeats{
			Ports: []model.RoomSeat{{
				Port:         0,
				UserID:       p.User.ID,
				AssignedAtMs: nowMs,
			}},
		},
		FrozenContext: model.RoomFrozenContext{
			ProviderID:      runCtx.Run.ProviderID,
			TargetID:        runCtx.Run.TargetID,
			CoreFingerprint: runCtx.Run.CoreFingerprint,
			ROMHash:         runCtx.Run.ROMHash,
			TargetOptions:   runCtx.Run.Extinfo.RuntimeOptions,
		},
		Status:      model.RoomStatusOpen,
		Version:     1,
		CreatedAtMs: nowMs,
		UpdatedAtMs: nowMs,
	}
	if err = s.Repository.CreateRoom(ctx, room); err != nil {
		return model.Room{}, fmt.Errorf("create room: %w", err)
	}
	s.touchHeartbeat(ctx, room.ID, p.User.ID)
	return s.hydrateRoom(ctx, room.ID)
}

func (s *Service) List(ctx context.Context, p model.Principal, gameID string) ([]model.Room, error) {
	if gameID != "" && !model.UUID(gameID) {
		return nil, invalidField("gameId")
	}
	items, err := s.Repository.OpenRooms(ctx, p.User.ID, gameID, p.User.AllowNSFW)
	if err != nil {
		return nil, fmt.Errorf("list open rooms: %w", err)
	}
	if err = s.hydrateRooms(ctx, items); err != nil {
		return nil, err
	}
	return items, nil
}

func (s *Service) Get(ctx context.Context, p model.Principal, roomID string) (model.Room, error) {
	if !model.UUID(roomID) {
		return model.Room{}, invalidField("roomId")
	}
	room, err := s.hydrateRoom(ctx, roomID)
	if err != nil {
		return model.Room{}, err
	}
	if err = s.ensureNSFWAllowed(ctx, room, p); err != nil {
		return model.Room{}, err
	}
	if err = s.ensureAccessible(room, p.User.ID); err != nil {
		return model.Room{}, err
	}
	return room, nil
}

func (s *Service) JoinByCode(ctx context.Context, p model.Principal, code string) (model.Room, error) {
	normalized := model.NormalizeInviteCode(code)
	if !model.ValidInviteCode(normalized) {
		return model.Room{}, invalidField("inviteCode")
	}
	if err := s.limit(ctx, "room:join:"+p.User.ID, joinCodeRateLimit); err != nil {
		return model.Room{}, err
	}
	room, err := s.Repository.RoomByInviteCode(ctx, normalized, p.User.AllowNSFW)
	if err != nil {
		return model.Room{}, fmt.Errorf("find room by invite code: %w", err)
	}
	if s.Hub.IsKicked(room.ID, p.User.ID) {
		return model.Room{}, model.ErrForbidden
	}
	s.Hub.AllowInviteAccess(room.ID, p.User.ID)
	return s.hydrateRoom(ctx, room.ID)
}

func (s *Service) Update(
	ctx context.Context,
	p model.Principal,
	roomID string,
	input model.UpdateRoomInput,
) (model.Room, error) {
	if !model.UUID(roomID) {
		return model.Room{}, invalidField("roomId")
	}
	if input.Version < 1 {
		return model.Room{}, invalidField("version")
	}
	room, err := s.Repository.Room(ctx, roomID)
	if err != nil {
		return model.Room{}, fmt.Errorf("read room for update: %w", err)
	}
	if room.Status != model.RoomStatusOpen {
		return model.Room{}, model.ErrNotFound
	}
	if err = s.ensureNSFWAllowed(ctx, room, p); err != nil {
		return model.Room{}, err
	}
	if err = s.ensureAccessible(room, p.User.ID); err != nil {
		return model.Room{}, err
	}
	nextVisibility, nextSeats, kickedUserID, err := applyRoomAction(room, p.User.ID, input, s.now().UnixMilli())
	if err != nil {
		return model.Room{}, err
	}
	if err = s.Repository.UpdateRoom(
		ctx, room.ID, input.Version, nextVisibility, nextSeats, s.now().UnixMilli(),
	); err != nil {
		return model.Room{}, fmt.Errorf("update room: %w", err)
	}
	if kickedUserID != "" {
		s.Hub.Kick(room.ID, kickedUserID)
	}
	updated, err := s.hydrateRoom(ctx, room.ID)
	if err != nil {
		return model.Room{}, err
	}
	s.Hub.Broadcast(room.ID, WSMessage{Type: "room_updated", Room: &updated})
	return updated, nil
}

func (s *Service) Close(ctx context.Context, p model.Principal, roomID string) error {
	if !model.UUID(roomID) {
		return invalidField("roomId")
	}
	room, err := s.Repository.Room(ctx, roomID)
	if err != nil {
		return fmt.Errorf("read room for close: %w", err)
	}
	if room.HostUserID != p.User.ID {
		return model.ErrForbidden
	}
	if room.Status != model.RoomStatusOpen {
		return nil
	}
	err = s.Repository.CloseRoom(ctx, room.ID, 0, s.now().UnixMilli())
	if err != nil && !errors.Is(err, model.ErrNotFound) {
		return fmt.Errorf("close room: %w", err)
	}
	s.Hub.CloseRoom(room.ID, "HOST_CLOSED")
	return nil
}

// CloseByHostRun closes any open room bound to a host run that just ended.
func (s *Service) CloseByHostRun(ctx context.Context, runID string) {
	if !model.UUID(runID) {
		return
	}
	room, err := s.Repository.ActiveRoomByRun(ctx, runID)
	if err != nil {
		return
	}
	nowMs := s.now().UnixMilli()
	closeErr := s.Repository.CloseRoom(ctx, room.ID, 0, nowMs)
	if closeErr != nil && !errors.Is(closeErr, model.ErrNotFound) {
		slog.Error("close room for ended run failed", "roomId", room.ID, "runId", runID, "error", closeErr)
		return
	}
	s.Hub.CloseRoom(room.ID, "HOST_CLOSED")
}

func (s *Service) reclaimStaleHostRoom(ctx context.Context, p model.Principal, nowMs int64) error {
	existing, err := s.Repository.ActiveRoomByHost(ctx, p.User.ID)
	if errors.Is(err, model.ErrNotFound) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("check active host room: %w", err)
	}
	hostOnline := s.Hub.IsOnline(existing.ID, p.User.ID)
	_, runErr := s.Runs.Get(ctx, p, existing.HostRunID)
	runMissing := errors.Is(runErr, model.ErrNotFound) || errors.Is(runErr, model.ErrContextExpired)
	if hostOnline && !runMissing {
		return model.ErrConflict
	}
	closeErr := s.Repository.CloseRoom(ctx, existing.ID, 0, nowMs)
	if closeErr != nil && !errors.Is(closeErr, model.ErrNotFound) {
		return fmt.Errorf("close stale host room: %w", closeErr)
	}
	s.Hub.CloseRoom(existing.ID, "HOST_CLOSED")
	return nil
}

func (s *Service) IceConfig(ctx context.Context, p model.Principal, roomID string) (model.RoomIceConfig, error) {
	if _, err := s.Get(ctx, p, roomID); err != nil {
		return model.RoomIceConfig{}, err
	}
	return s.Ice.Build(p.User.ID, s.now()), nil
}

func (s *Service) AuthorizeSocket(ctx context.Context, p model.Principal, roomID string) (model.Room, error) {
	room, err := s.Get(ctx, p, roomID)
	if err != nil {
		return model.Room{}, err
	}
	if room.Status != model.RoomStatusOpen {
		return model.Room{}, model.ErrNotFound
	}
	return room, nil
}

func (s *Service) OnClientConnected(
	ctx context.Context,
	client *Client,
	closeFn func(int, string, []byte),
) (WSMessage, error) {
	s.Hub.Register(client, closeFn)
	s.touchHeartbeat(ctx, client.RoomID, client.UserID)
	room, err := s.hydrateRoom(ctx, client.RoomID)
	if err != nil {
		return WSMessage{}, err
	}
	client.HostUserID = room.HostUserID
	s.Hub.Broadcast(client.RoomID, WSMessage{Type: "room_updated", Room: &room})
	ice := s.Ice.Build(client.UserID, s.now())
	return WSMessage{Type: "room_snapshot", Room: &room, IceConfig: &ice}, nil
}

func (s *Service) OnClientDisconnected(ctx context.Context, client *Client) {
	if !s.Hub.Unregister(client) {
		return
	}
	room, err := s.hydrateRoom(ctx, client.RoomID)
	if err != nil {
		return
	}
	s.Hub.Broadcast(client.RoomID, WSMessage{Type: "room_updated", Room: &room})
}

func (s *Service) HandleSignal(ctx context.Context, client *Client, msg WSMessage) {
	client.TouchActivity(s.now())
	switch msg.Type {
	case "ping":
		s.touchHeartbeat(ctx, client.RoomID, client.UserID)
		s.Hub.SendToUser(client.RoomID, client.UserID, WSMessage{Type: "pong"})
	case "peer_ready":
		s.handlePeerReady(ctx, client, msg)
	case "rtc_offer", "rtc_answer", "rtc_ice":
		if !model.UUID(msg.ToUserID) || !model.UUID(msg.PeerSessionID) {
			return
		}
		if msg.ToUserID == client.UserID {
			return
		}
		if client.HostUserID != "" && client.UserID != client.HostUserID && msg.ToUserID != client.HostUserID {
			return
		}
		delivered := s.Hub.SendToUser(client.RoomID, msg.ToUserID, WSMessage{
			Type:          msg.Type,
			FromUserID:    client.UserID,
			ToUserID:      msg.ToUserID,
			PeerSessionID: msg.PeerSessionID,
			Payload:       msg.Payload,
		})
		slog.Info("room signal",
			"type", msg.Type,
			"roomId", client.RoomID,
			"from", client.UserID,
			"to", msg.ToUserID,
			"session", msg.PeerSessionID,
			"delivered", delivered,
			"ice", describeIceCandidate(msg.Type, msg.Payload),
		)
	}
}

func (s *Service) handlePeerReady(ctx context.Context, client *Client, msg WSMessage) {
	if !model.UUID(msg.PeerSessionID) {
		return
	}
	room, err := s.Repository.Room(ctx, client.RoomID)
	if err != nil || room.Status != model.RoomStatusOpen {
		return
	}
	if client.UserID == room.HostUserID {
		return
	}
	role := "spectator"
	if room.Seats.HasUser(client.UserID) {
		role = "player"
	}
	delivered := s.Hub.SendToUser(client.RoomID, room.HostUserID, WSMessage{
		Type:          "peer_connect_request",
		TargetUserID:  client.UserID,
		PeerSessionID: msg.PeerSessionID,
		Role:          role,
	})
	slog.Info("room signal",
		"type", "peer_ready",
		"roomId", client.RoomID,
		"from", client.UserID,
		"to", room.HostUserID,
		"session", msg.PeerSessionID,
		"delivered", delivered,
	)
}

func describeIceCandidate(msgType string, payload json.RawMessage) string {
	if msgType != "rtc_ice" || len(payload) == 0 {
		return ""
	}
	var body struct {
		Candidate string `json:"candidate"`
	}
	if err := json.Unmarshal(payload, &body); err != nil || body.Candidate == "" {
		return "empty"
	}
	kind := "unknown"
	fields := splitCandidateFields(body.Candidate)
	for i := 0; i+1 < len(fields); i++ {
		if fields[i] == "typ" {
			kind = fields[i+1]
			break
		}
	}
	if len(fields) > 4 && len(fields[4]) > 6 && fields[4][len(fields[4])-6:] == ".local" {
		return kind + ":mdns"
	}
	if len(fields) > 2 {
		return kind + ":" + fields[2]
	}
	return kind
}

func splitCandidateFields(s string) []string {
	var out []string
	start := -1
	for i := 0; i < len(s); i++ {
		if s[i] == ' ' {
			if start >= 0 {
				out = append(out, s[start:i])
				start = -1
			}
		} else if start < 0 {
			start = i
		}
	}
	if start >= 0 {
		out = append(out, s[start:])
	}
	return out
}

func (s *Service) RunCleanup(ctx context.Context) {
	ticker := time.NewTicker(cleanupInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.sweep(ctx)
		}
	}
}

func (s *Service) sweep(ctx context.Context) {
	now := s.now()
	hosts, err := s.Repository.OpenRoomHosts(ctx)
	if err != nil {
		slog.Error("sweep open rooms failed", "error", err)
		return
	}
	for _, row := range hosts {
		s.sweepRoom(ctx, row, now)
	}
	cutoff := now.Add(-closedRoomRetention).UnixMilli()
	if _, err = s.Repository.CleanupClosedRooms(ctx, cutoff, closedRoomCleanupBatch); err != nil {
		slog.Error("cleanup closed rooms failed", "error", err)
	}
}

func (s *Service) sweepRoom(ctx context.Context, row persistence.RoomHostRow, now time.Time) {
	invalid, err := s.Repository.RoomHealthInvalid(ctx, row.ID)
	if err == nil && invalid {
		_ = s.Repository.CloseRoom(ctx, row.ID, 0, now.UnixMilli())
		s.Hub.CloseRoom(row.ID, "UNAVAILABLE")
		return
	}
	if s.hostRunMissing(ctx, row.HostRunID) {
		_ = s.Repository.CloseRoom(ctx, row.ID, 0, now.UnixMilli())
		s.Hub.CloseRoom(row.ID, "HOST_CLOSED")
		return
	}
	if !s.hostAlive(ctx, row, now) {
		_ = s.Repository.CloseRoom(ctx, row.ID, 0, now.UnixMilli())
		s.Hub.CloseRoom(row.ID, "HOST_TIMEOUT")
		return
	}
	s.sweepExpiredSeats(ctx, row.ID, now)
}

func (s *Service) hostRunMissing(ctx context.Context, runID string) bool {
	if s.Redis == nil || runID == "" {
		return false
	}
	exists, err := s.Redis.Exists(ctx, "run:"+runID)
	if err != nil {
		return false
	}
	return !exists
}

func (s *Service) hostAlive(ctx context.Context, row persistence.RoomHostRow, now time.Time) bool {
	if last, online := s.Hub.LastActivity(row.ID, row.HostUserID); online {
		if !last.IsZero() && now.Sub(last) <= hostDisconnectGrace {
			return true
		}
		return s.hasHeartbeat(ctx, row.ID, row.HostUserID)
	}
	if since, ok := s.Hub.DisconnectedSince(row.ID, row.HostUserID); ok {
		return now.Sub(since) <= hostDisconnectGrace
	}
	if s.hasHeartbeat(ctx, row.ID, row.HostUserID) {
		return true
	}
	return now.Sub(time.UnixMilli(row.CreatedAtMs)) <= hostDisconnectGrace
}

func (s *Service) sweepExpiredSeats(ctx context.Context, roomID string, now time.Time) {
	room, err := s.Repository.Room(ctx, roomID)
	if err != nil || room.Status != model.RoomStatusOpen {
		return
	}
	changed := false
	kept := make([]model.RoomSeat, 0, len(room.Seats.Ports))
	for _, seat := range room.Seats.Ports {
		if seat.UserID == room.HostUserID || s.Hub.IsOnline(roomID, seat.UserID) {
			kept = append(kept, seat)
			continue
		}
		since, ok := s.Hub.DisconnectedSince(roomID, seat.UserID)
		if ok && now.Sub(since) > seatReconnectGrace {
			changed = true
			s.Hub.ClearDisconnected(roomID, seat.UserID)
			if room.Seats.P1HandoffUserID != nil && *room.Seats.P1HandoffUserID == seat.UserID {
				room.Seats.P1HandoffUserID = nil
			}
			continue
		}
		kept = append(kept, seat)
	}
	if !changed {
		return
	}
	room.Seats.Ports = kept
	err = s.Repository.UpdateRoom(ctx, room.ID, room.Version, room.Visibility, room.Seats, now.UnixMilli())
	if err != nil {
		return
	}
	if updated, hydrateErr := s.hydrateRoom(ctx, room.ID); hydrateErr == nil {
		s.Hub.Broadcast(room.ID, WSMessage{Type: "room_updated", Room: &updated})
	}
}

func (s *Service) ensureNSFWAllowed(ctx context.Context, room model.Room, p model.Principal) error {
	if p.User.AllowNSFW || room.HostUserID == p.User.ID {
		return nil
	}
	nsfw, err := s.Repository.GameHasNSFW(ctx, room.GameID)
	if err != nil {
		return fmt.Errorf("check room game NSFW: %w", err)
	}
	if nsfw {
		return model.ErrNotFound
	}
	return nil
}

func (s *Service) ensureAccessible(room model.Room, userID string) error {
	if s.Hub.IsKicked(room.ID, userID) {
		return model.ErrForbidden
	}
	if room.Visibility == model.RoomVisibilityFriends || room.HostUserID == userID ||
		room.Seats.HasUser(userID) || s.Hub.HasInviteAccess(room.ID, userID) {
		return nil
	}
	return model.ErrForbidden
}

func (s *Service) hydrateRoom(ctx context.Context, roomID string) (model.Room, error) {
	room, err := s.Repository.Room(ctx, roomID)
	if err != nil {
		return model.Room{}, fmt.Errorf("read room: %w", err)
	}
	items := []model.Room{room}
	if err = s.hydrateRooms(ctx, items); err != nil {
		return model.Room{}, err
	}
	return items[0], nil
}

func (s *Service) hydrateRooms(ctx context.Context, items []model.Room) error {
	idSet := make(map[string]struct{})
	for i := range items {
		for _, seat := range items[i].Seats.Ports {
			idSet[seat.UserID] = struct{}{}
		}
	}
	ids := make([]string, 0, len(idSet))
	for id := range idSet {
		ids = append(ids, id)
	}
	names, err := s.Repository.RoomUserDisplayNames(ctx, ids)
	if err != nil {
		return fmt.Errorf("load room seat display names: %w", err)
	}
	for i := range items {
		for j := range items[i].Seats.Ports {
			if name, ok := names[items[i].Seats.Ports[j].UserID]; ok {
				items[i].Seats.Ports[j].DisplayName = name
			}
		}
		s.Hub.Enrich(&items[i])
	}
	return nil
}

func (s *Service) limit(ctx context.Context, subject string, maximum int) error {
	if s.DisableRateLimit || s.Redis == nil {
		return nil
	}
	if err := s.Redis.Limit(ctx, subject, maximum); err != nil {
		return fmt.Errorf("room rate limit: %w", err)
	}
	return nil
}

func (s *Service) touchHeartbeat(ctx context.Context, roomID, userID string) {
	if s.Redis == nil {
		return
	}
	_ = s.Redis.Set(ctx, "room:hb:"+roomID+":"+userID, "1", heartbeatTTL)
}

func (s *Service) hasHeartbeat(ctx context.Context, roomID, userID string) bool {
	if s.Redis == nil {
		return false
	}
	_, err := s.Redis.Get(ctx, "room:hb:"+roomID+":"+userID)
	return err == nil
}

func extractMultiplayerMaxPorts(envelopeRaw json.RawMessage) (int64, error) {
	var envelope struct {
		Runtime struct {
			Capabilities struct {
				Multiplayer *struct {
					MaxPorts    int64 `json:"maxPorts"`
					MediaStream bool  `json:"mediaStream"`
				} `json:"multiplayer"`
			} `json:"capabilities"`
		} `json:"runtime"`
	}
	if err := json.Unmarshal(envelopeRaw, &envelope); err != nil {
		return 0, model.ErrInvalid
	}
	mp := envelope.Runtime.Capabilities.Multiplayer
	if mp == nil || !mp.MediaStream || mp.MaxPorts < 1 || mp.MaxPorts > model.RoomMaxPlayersLimit {
		return 0, model.ErrInvalid
	}
	return mp.MaxPorts, nil
}

func generateInviteCode() (string, error) {
	buf := make([]byte, model.RoomInviteCodeLength)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate invite code: %w", err)
	}
	out := make([]byte, model.RoomInviteCodeLength)
	for i, b := range buf {
		out[i] = inviteAlphabet[int(b)%len(inviteAlphabet)]
	}
	return string(out), nil
}

func invalidField(field string) error {
	return fmt.Errorf("%s: %w", field, model.ErrInvalid)
}

func applyRoomAction(
	room model.Room,
	actorID string,
	input model.UpdateRoomInput,
	nowMs int64,
) (string, model.RoomSeats, string, error) {
	seats := cloneSeats(room.Seats)
	switch input.Action {
	case model.RoomActionClaimSeat:
		return room.Visibility, seats, "", claimSeat(&seats, room.MaxPlayers, actorID, input.Port, nowMs)
	case model.RoomActionLeaveSeat:
		if actorID == room.HostUserID {
			return "", seats, "", model.ErrForbidden
		}
		removeUserFromSeats(&seats, actorID)
		return room.Visibility, seats, "", nil
	default:
		if actorID != room.HostUserID {
			return "", seats, "", model.ErrForbidden
		}
		return applyHostAction(room, seats, input, nowMs)
	}
}

func applyHostAction(
	room model.Room,
	seats model.RoomSeats,
	input model.UpdateRoomInput,
	nowMs int64,
) (string, model.RoomSeats, string, error) {
	switch input.Action {
	case model.RoomActionVisibility:
		if input.Visibility == nil || !model.ValidRoomVisibility(*input.Visibility) {
			return "", seats, "", invalidField("visibility")
		}
		return *input.Visibility, seats, "", nil
	case model.RoomActionAssignSeat:
		return room.Visibility, seats, "", assignSeat(&seats, room.MaxPlayers, room.HostUserID, input, nowMs)
	case model.RoomActionClearSeat:
		return room.Visibility, seats, "", clearSeat(&seats, room.MaxPlayers, input.Port)
	case model.RoomActionSetP1Handoff:
		return room.Visibility, seats, "", setP1Handoff(&seats, room.HostUserID, input.TargetUserID)
	case model.RoomActionKickUser:
		if input.TargetUserID == nil || !model.UUID(*input.TargetUserID) || *input.TargetUserID == room.HostUserID {
			return "", seats, "", invalidField("targetUserId")
		}
		removeUserFromSeats(&seats, *input.TargetUserID)
		if seats.P1HandoffUserID != nil && *seats.P1HandoffUserID == *input.TargetUserID {
			seats.P1HandoffUserID = nil
		}
		return room.Visibility, seats, *input.TargetUserID, nil
	default:
		return "", seats, "", invalidField("action")
	}
}

func cloneSeats(src model.RoomSeats) model.RoomSeats {
	out := model.RoomSeats{Ports: append([]model.RoomSeat(nil), src.Ports...)}
	if src.P1HandoffUserID != nil {
		v := *src.P1HandoffUserID
		out.P1HandoffUserID = &v
	}
	return out
}

func claimSeat(seats *model.RoomSeats, maxPlayers int64, userID string, portPtr *int64, nowMs int64) error {
	if portPtr == nil || *portPtr < 1 || *portPtr >= maxPlayers {
		return invalidField("port")
	}
	port := *portPtr
	if idx := seats.FindPort(port); idx >= 0 {
		if seats.Ports[idx].UserID == userID {
			return nil
		}
		return model.ErrConflict
	}
	removeUserFromSeats(seats, userID)
	seats.Ports = append(seats.Ports, model.RoomSeat{Port: port, UserID: userID, AssignedAtMs: nowMs})
	sortSeats(seats)
	return nil
}

func assignSeat(
	seats *model.RoomSeats,
	maxPlayers int64,
	hostUserID string,
	input model.UpdateRoomInput,
	nowMs int64,
) error {
	if input.Port == nil || *input.Port < 1 || *input.Port >= maxPlayers {
		return invalidField("port")
	}
	if input.TargetUserID == nil || !model.UUID(*input.TargetUserID) || *input.TargetUserID == hostUserID {
		return invalidField("targetUserId")
	}
	port := *input.Port
	target := *input.TargetUserID
	removeUserFromSeats(seats, target)
	if idx := seats.FindPort(port); idx >= 0 {
		seats.Ports[idx] = model.RoomSeat{Port: port, UserID: target, AssignedAtMs: nowMs}
	} else {
		seats.Ports = append(seats.Ports, model.RoomSeat{Port: port, UserID: target, AssignedAtMs: nowMs})
	}
	sortSeats(seats)
	return nil
}

func clearSeat(seats *model.RoomSeats, maxPlayers int64, portPtr *int64) error {
	if portPtr == nil || *portPtr < 1 || *portPtr >= maxPlayers {
		return invalidField("port")
	}
	idx := seats.FindPort(*portPtr)
	if idx < 0 {
		return nil
	}
	seats.Ports = append(seats.Ports[:idx], seats.Ports[idx+1:]...)
	return nil
}

func setP1Handoff(seats *model.RoomSeats, hostUserID string, targetUserID *string) error {
	if targetUserID == nil || *targetUserID == "" || *targetUserID == hostUserID {
		seats.P1HandoffUserID = nil
		return nil
	}
	if !model.UUID(*targetUserID) {
		return invalidField("targetUserId")
	}
	v := *targetUserID
	seats.P1HandoffUserID = &v
	return nil
}

func removeUserFromSeats(seats *model.RoomSeats, userID string) {
	kept := seats.Ports[:0]
	for _, seat := range seats.Ports {
		if seat.UserID != userID {
			kept = append(kept, seat)
		}
	}
	seats.Ports = kept
}

func sortSeats(seats *model.RoomSeats) {
	sort.Slice(seats.Ports, func(i, j int) bool { return seats.Ports[i].Port < seats.Ports[j].Port })
}
