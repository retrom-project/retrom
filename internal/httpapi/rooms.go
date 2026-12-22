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
	wsReadLimitBytes = 256 * 1024
	wsWriteTimeout   = 10 * time.Second
)

func (s *Server) createRoom(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	var input model.CreateRoomInput
	if err := decode(r, &input); err != nil {
		return err
	}
	room, err := s.Rooms.Create(r.Context(), p, input)
	if err != nil {
		return wrap(err)
	}
	return respond(w, room)
}

func (s *Server) listRooms(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	items, err := s.Rooms.List(r.Context(), p, r.URL.Query().Get("gameId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, map[string]any{"items": items})
}

func (s *Server) getRoom(w http.ResponseWriter, r *http.Request, p model.Principal) error {
	room, err := s.Rooms.Get(r.Context(), p, r.PathValue("roomId"))
	if err != nil {
		return wrap(err)
	}
	return respond(w, room)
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
	return respond(w, room)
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
	return respond(w, room)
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
	return respond(w, config)
}

func (s *Server) roomWebSocket(w http.ResponseWriter, r *http.Request) {
	if !s.originValid(r) {
		writeError(w, model.ErrForbidden)
		return
	}
	p, _, err := s.principal(r, false)
	if err != nil {
		writeError(w, err)
		return
	}
	roomID := r.PathValue("roomId")
	if _, err = s.Rooms.AuthorizeSocket(r.Context(), p, roomID); err != nil {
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
	s.serveRoomSocket(r.Context(), conn, roomID, p)
}

func (s *Server) serveRoomSocket(
	parentCtx context.Context,
	conn *websocket.Conn,
	roomID string,
	p model.Principal,
) {
	ctx, cancel := context.WithCancel(parentCtx)
	defer cancel()
	client := &rooms.Client{
		RoomID:       roomID,
		UserID:       p.User.ID,
		DisplayName:  p.User.DisplayName,
		ConnectionID: uuid.NewString(),
		Send:         make(chan []byte, 64),
	}
	closeFn := func(code int, reason string) {
		cancel()
		_ = conn.Close(websocket.StatusCode(code), reason)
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
		for {
			select {
			case <-ctx.Done():
				return
			case payload := <-client.Send:
				if writeErr := writeWSMessage(ctx, conn, payload); writeErr != nil {
					cancel()
					return
				}
			}
		}
	}()

	s.readRoomSocketLoop(ctx, conn, client)
	cancel()
	<-writeDone
}

func (s *Server) readRoomSocketLoop(ctx context.Context, conn *websocket.Conn, client *rooms.Client) {
	for {
		msgType, data, err := conn.Read(ctx)
		if err != nil {
			return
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
