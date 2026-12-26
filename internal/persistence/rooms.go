package persistence

import (
	"context"
	"encoding/json"
	"fmt"

	"retrom/internal/model"
)

type RoomHostRow struct {
	ID          string
	HostUserID  string
	HostRunID   string
	GameID      string
	CreatedAtMs int64
}

const roomSelect = `SELECT jsonb_build_object(
 'id',r.id,'inviteCode',r.invite_code,'hostUserId',r.host_user_id,
 'hostDisplayName',u.display_name,'hostRunId',r.host_run_id,
 'gameId',r.game_id,'gameTitle',g.title,
 'gameCoverUrl',(SELECT '/api/v1/games/'||g.id||'/media/'||m.id FROM game_media_tab m
  WHERE m.game_id=g.id AND m.kind='cover' AND m.status='active' ORDER BY m.ordinal LIMIT 1),
 'directoryName',d.name,'coreId',r.core_id,'mode',r.mode,'visibility',r.visibility,
 'maxPlayers',r.max_players,'seats',r.seats_json,'spectatorCount',0,
 'members','[]'::jsonb,'frozenContext',r.frozen_context_json,
 'status',r.status,'version',r.version,
 'createdAtMs',r.created_at_ms,'updatedAtMs',r.updated_at_ms,'closedAtMs',r.closed_at_ms)
 FROM play_room_tab r
 JOIN user_tab u ON u.id=r.host_user_id
 JOIN game_tab g ON g.id=r.game_id
 JOIN platform_instance_tab d ON d.id=g.platform_instance_id`

func (r *Repository) CreateRoom(ctx context.Context, room model.Room) error {
	seatsJSON, err := json.Marshal(room.Seats)
	if err != nil {
		return fmt.Errorf("encode room seats: %w", err)
	}
	frozenJSON, err := json.Marshal(room.FrozenContext)
	if err != nil {
		return fmt.Errorf("encode room frozen context: %w", err)
	}
	_, err = r.db.Exec(ctx, `INSERT INTO play_room_tab(
 id,invite_code,host_user_id,host_run_id,game_id,core_id,mode,visibility,
 max_players,seats_json,frozen_context_json,status,version,active_slot,
 created_at_ms,updated_at_ms,closed_at_ms)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,'open',1,1,$12,$12,NULL)`,
		room.ID, room.InviteCode, room.HostUserID, room.HostRunID,
		room.GameID, room.CoreID, room.Mode, room.Visibility,
		room.MaxPlayers, string(seatsJSON), string(frozenJSON), room.CreatedAtMs)
	return failure("create room", err)
}

func (r *Repository) Room(ctx context.Context, id string) (model.Room, error) {
	return readJSON[model.Room](ctx, r, roomSelect+` WHERE r.id=$1`, id)
}

func (r *Repository) ActiveRoomByHost(ctx context.Context, hostUserID string) (model.Room, error) {
	return readJSON[model.Room](ctx, r,
		roomSelect+` WHERE r.host_user_id=$1 AND r.active_slot=1 AND r.status='open'`, hostUserID)
}

func (r *Repository) ActiveRoomByRun(ctx context.Context, hostRunID string) (model.Room, error) {
	return readJSON[model.Room](ctx, r,
		roomSelect+` WHERE r.host_run_id=$1 AND r.active_slot=1 AND r.status='open'`, hostRunID)
}

func (r *Repository) RoomByInviteCode(ctx context.Context, code string, includeNSFW bool) (model.Room, error) {
	return readJSON[model.Room](ctx, r,
		roomSelect+` WHERE r.invite_code=$1 AND r.active_slot=1 AND r.status='open'
 AND g.status='published' AND d.enabled AND u.status='active'`+gameNSFWClause(includeNSFW), code)
}

func (r *Repository) OpenRooms(ctx context.Context, userID, gameID string, includeNSFW bool) ([]model.Room, error) {
	query := roomSelect + ` WHERE r.status='open' AND r.active_slot=1
 AND g.status='published' AND d.enabled AND u.status='active'
 AND ($2='' OR r.game_id=$2)` + gameNSFWClause(includeNSFW) + `
 AND (r.visibility='friends' OR r.host_user_id=$1
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(r.seats_json->'ports') AS elem WHERE elem->>'userId'=$1))
 ORDER BY r.updated_at_ms DESC, r.id LIMIT 100`
	return listJSON[model.Room](ctx, r, query, userID, gameID)
}

func (r *Repository) GameHasNSFW(ctx context.Context, gameID string) (bool, error) {
	var nsfw bool
	err := r.db.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM game_tag_tab gt JOIN tag_tab t ON t.id=gt.tag_id
 WHERE gt.game_id=$1 AND t.status='active' AND t.nsfw)`, gameID).Scan(&nsfw)
	if err != nil {
		return false, failure("check game NSFW tag", err)
	}
	return nsfw, nil
}

func (r *Repository) UpdateRoom(
	ctx context.Context,
	id string,
	version int64,
	visibility string,
	seats model.RoomSeats,
	nowMs int64,
) error {
	seatsJSON, err := json.Marshal(seats)
	if err != nil {
		return fmt.Errorf("encode room seats: %w", err)
	}
	tag, err := r.db.Exec(ctx, `UPDATE play_room_tab
 SET visibility=$3, seats_json=$4::jsonb, version=version+1, updated_at_ms=$5
 WHERE id=$1 AND status='open' AND active_slot=1 AND version=$2`,
		id, version, visibility, string(seatsJSON), nowMs)
	if err != nil {
		return failure("update room", err)
	}
	if tag.RowsAffected() == 0 {
		return model.ErrConflict
	}
	return nil
}

func (r *Repository) CloseRoom(ctx context.Context, id string, version, nowMs int64) error {
	tag, err := r.db.Exec(ctx, `UPDATE play_room_tab
 SET status='closed', active_slot=NULL, version=version+1, updated_at_ms=$3, closed_at_ms=$3
 WHERE id=$1 AND status='open' AND ($2=0 OR version=$2)`,
		id, version, nowMs)
	if err != nil {
		return failure("close room", err)
	}
	if tag.RowsAffected() == 0 {
		if version > 0 {
			return model.ErrConflict
		}
		return model.ErrNotFound
	}
	return nil
}

func (r *Repository) OpenRoomHosts(ctx context.Context) ([]RoomHostRow, error) {
	rows, err := r.db.Query(ctx, `SELECT r.id, r.host_user_id, r.host_run_id, r.game_id, r.created_at_ms
 FROM play_room_tab r WHERE r.status='open' AND r.active_slot=1`)
	if err != nil {
		return nil, failure("list open room hosts", err)
	}
	defer rows.Close()
	result := make([]RoomHostRow, 0)
	for rows.Next() {
		var row RoomHostRow
		if err = rows.Scan(&row.ID, &row.HostUserID, &row.HostRunID, &row.GameID, &row.CreatedAtMs); err != nil {
			return nil, failure("scan open room host", err)
		}
		result = append(result, row)
	}
	return result, failure("iterate open room hosts", rows.Err())
}

func (r *Repository) RoomUserDisplayNames(ctx context.Context, userIDs []string) (map[string]string, error) {
	names := make(map[string]string, len(userIDs))
	if len(userIDs) == 0 {
		return names, nil
	}
	rows, err := r.db.Query(ctx, `SELECT id, display_name FROM user_tab WHERE id = ANY($1)`, userIDs)
	if err != nil {
		return nil, failure("read room user display names", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, name string
		if err = rows.Scan(&id, &name); err != nil {
			return nil, failure("scan room user display name", err)
		}
		names[id] = name
	}
	return names, failure("iterate room user display names", rows.Err())
}

func (r *Repository) RoomHealthInvalid(ctx context.Context, roomID string) (bool, error) {
	var valid bool
	err := r.db.QueryRow(ctx, `SELECT EXISTS(
 SELECT 1 FROM play_room_tab r
 JOIN user_tab u ON u.id=r.host_user_id
 JOIN game_tab g ON g.id=r.game_id
 JOIN platform_instance_tab d ON d.id=g.platform_instance_id
 WHERE r.id=$1 AND r.status='open' AND u.status='active' AND g.status='published' AND d.enabled)`,
		roomID).Scan(&valid)
	if err != nil {
		return false, failure("check room health", err)
	}
	return !valid, nil
}

func (r *Repository) CleanupClosedRooms(ctx context.Context, closedBeforeMs int64, limit int) (int64, error) {
	tag, err := r.db.Exec(ctx, `DELETE FROM play_room_tab WHERE id IN (
 SELECT id FROM play_room_tab WHERE status='closed' AND closed_at_ms IS NOT NULL AND closed_at_ms<=$1
 ORDER BY closed_at_ms, id LIMIT $2)`, closedBeforeMs, limit)
	if err != nil {
		return 0, failure("cleanup closed rooms", err)
	}
	return tag.RowsAffected(), nil
}
