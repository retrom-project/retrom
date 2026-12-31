package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/service/rooms"
)

const (
	wsReadLimitBytes        = 256 * 1024
	wsWriteTimeout          = 10 * time.Second
	wsReadIdleTimeout       = 75 * time.Second
	wsPingInterval          = 25 * time.Second
	wsSessionCheckInterval  = 60 * time.Second
	wsSignalRateWindow      = 10 * time.Second
	wsSignalRateMaxMessages = 200
)

type wsCloseRequest struct {
	code   int
	reason string
	notice []byte
}

func (s *Server) createRoom(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.CreateRoomInput
	if err := decode(r, &input); err != nil {
		return err
	}
	room, err := s.Rooms.Create(r.Context(), p, input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, room)
}

func (s *Server) listRooms(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	items, err := s.Rooms.List(r.Context(), p, r.URL.Query().Get("gameId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, map[string]any{"items": items})
}

func (s *Server) getRoom(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	room, err := s.Rooms.Get(r.Context(), p, r.PathValue("roomId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, room)
}

func (s *Server) joinRoomByCode(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.JoinRoomByCodeInput
	if err := decode(r, &input); err != nil {
		return err
	}
	room, err := s.Rooms.JoinByCode(r.Context(), p, input.InviteCode)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, room)
}

func (s *Server) updateRoom(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.UpdateRoomInput
	if err := decode(r, &input); err != nil {
		return err
	}
	room, err := s.Rooms.Update(r.Context(), p, r.PathValue("roomId"), input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, room)
}

func (s *Server) closeRoom(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	if err := s.Rooms.Close(r.Context(), p, r.PathValue("roomId")); err != nil {
		return wrap(err)
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (s *Server) roomIceConfig(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	config, err := s.Rooms.IceConfig(r.Context(), p, r.PathValue("roomId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, r, config)
}

func (s *Server) roomWebSocket(w http.ResponseWriter, r *http.Request) {
	if !s.originValid(r) {
		writeError(w, model.ErrForbidden)
		return
	}
	p, token, err := s.principal(r, false)
	if err != nil {
		writeError(w, err)
		return
	}
	roomID := r.PathValue("roomId")
	room, err := s.Rooms.AuthorizeSocket(r.Context(), p, roomID)
	if err != nil {
		writeError(w, wrap(err))
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true, // Origin already strictly verified by s.originValid above.
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(wsReadLimitBytes)
	s.serveRoomSocket(r.Context(), conn, room, p, token)
}

func (s *Server) serveRoomSocket(
	parentCtx context.Context,
	conn *websocket.Conn,
	room model.Room,
	p model.Principal,
	sessionToken string,
) {
	ctx, cancel := context.WithCancel(parentCtx)
	defer cancel()
	client := &rooms.Client{
		RoomID:       room.ID,
		HostUserID:   room.HostUserID,
		UserID:       p.User.ID,
		DisplayName:  p.User.DisplayName,
		ConnectionID: uuid.NewString(),
		Send:         make(chan []byte, 64),
	}
	closeCh := make(chan wsCloseRequest, 1)
	closeFn := func(code int, reason string, notice []byte) {
		select {
		case closeCh <- wsCloseRequest{code: code, reason: reason, notice: notice}:
		default:
			cancel()
		}
	}
	snapshot, err := s.Rooms.OnClientConnected(ctx, client, closeFn)
	if err != nil {
		_ = conn.Close(websocket.StatusInternalError, "ROOM_UNAVAILABLE")
		return
	}
	defer func() {
		s.Rooms.OnClientDisconnected(context.WithoutCancel(parentCtx), client)
		_ = conn.Close(websocket.StatusNormalClosure, "")
	}()

	if raw, encodeErr := json.Marshal(snapshot); encodeErr == nil {
		if writeErr := writeWSMessage(ctx, conn, raw); writeErr != nil {
			return
		}
	}

	writeDone := make(chan struct{})
	go func() {
		defer close(writeDone)
		s.writeRoomSocketLoop(ctx, cancel, conn, client, closeCh, sessionToken)
	}()

	s.readRoomSocketLoop(ctx, conn, client)
	cancel()
	<-writeDone
}

func (s *Server) writeRoomSocketLoop(
	ctx context.Context,
	cancel context.CancelFunc,
	conn *websocket.Conn,
	client *rooms.Client,
	closeCh <-chan wsCloseRequest,
	sessionToken string,
) {
	pingTicker := time.NewTicker(wsPingInterval)
	defer pingTicker.Stop()
	sessionTicker := time.NewTicker(wsSessionCheckInterval)
	defer sessionTicker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case req := <-closeCh:
			if len(req.notice) > 0 {
				_ = writeWSMessage(ctx, conn, req.notice)
			}
			_ = conn.Close(websocket.StatusCode(req.code), req.reason)
			cancel()
			return
		case payload := <-client.Send:
			if writeErr := writeWSMessage(ctx, conn, payload); writeErr != nil {
				cancel()
				return
			}
		case <-pingTicker.C:
			pingCtx, pingCancel := context.WithTimeout(ctx, wsWriteTimeout)
			pingErr := conn.Ping(pingCtx)
			pingCancel()
			if pingErr != nil {
				cancel()
				return
			}
			client.TouchActivity(time.Now())
		case <-sessionTicker.C:
			if sessionToken == "" || s.Accounts == nil {
				continue
			}
			checkCtx, checkCancel := context.WithTimeout(ctx, wsWriteTimeout)
			_, authErr := s.Accounts.Authenticate(checkCtx, sessionToken, false)
			checkCancel()
			if authErr != nil {
				_ = conn.Close(websocket.StatusPolicyViolation, "SESSION_EXPIRED")
				cancel()
				return
			}
		}
	}
}

func (s *Server) readRoomSocketLoop(ctx context.Context, conn *websocket.Conn, client *rooms.Client) {
	windowStart := time.Now()
	windowCount := 0
	for {
		readCtx, readCancel := context.WithTimeout(ctx, wsReadIdleTimeout)
		msgType, data, err := conn.Read(readCtx)
		readCancel()
		if err != nil {
			return
		}
		now := time.Now()
		client.TouchActivity(now)
		if now.Sub(windowStart) >= wsSignalRateWindow {
			windowStart = now
			windowCount = 0
		}
		windowCount++
		if windowCount > wsSignalRateMaxMessages {
			continue
		}
		if msgType != websocket.MessageText {
			continue
		}
		var msg rooms.WSMessage
		if err = json.Unmarshal(data, &msg); err != nil {
			slog.Debug("ignore malformed room ws payload", "roomId", client.RoomID, "userId", client.UserID)
			continue
		}
		s.Rooms.HandleSignal(ctx, client, msg)
	}
}

func writeWSMessage(ctx context.Context, conn *websocket.Conn, payload []byte) error {
	writeCtx, cancel := context.WithTimeout(ctx, wsWriteTimeout)
	defer cancel()
	if err := conn.Write(writeCtx, websocket.MessageText, payload); err != nil {
		return fmt.Errorf("write room ws message: %w", err)
	}
	return nil
}
