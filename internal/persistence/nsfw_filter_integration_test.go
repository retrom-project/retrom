//go:build integration

package persistence_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"

	"retrom/internal/model"
	"retrom/internal/persistence"
	"retrom/internal/testsupport"
)

func TestUserPreferencesAndNSFWFiltering(t *testing.T) {
	t.Parallel()
	f := testsupport.Library(t)
	assertUserPreferenceSessionPreserved(t, f)
	normalTagID, nsfwTagID := seedNSFWTags(t, f)
	sfwGameID, nsfwGameID := seedNSFWGamesAndActivity(t, f, normalTagID, nsfwTagID)
	assertNSFWGamesAndLetters(t, f, sfwGameID, nsfwGameID)
	assertNSFWCounts(t, f)
	assertNSFWTags(t, f, normalTagID)
	assertNSFWRecentAndSaves(t, f, nsfwGameID)
	assertNSFWRooms(t, f, sfwGameID, nsfwGameID)
	assertDisplayNamePreservesSession(t, f)
}

func assertUserPreferenceSessionPreserved(t *testing.T, f testsupport.Fixture) {
	t.Helper()
	ctx, userID := t.Context(), f.Principal.User.ID
	initial, err := f.Repository.User(ctx, userID)
	if err != nil || initial.AllowNSFW {
		t.Fatalf("initial user=%+v err=%v", initial, err)
	}
	if err = f.Repository.CreateSession(ctx, uuid.NewString(), userID, "pref-session-token", 1000); err != nil {
		t.Fatal(err)
	}
	if err = f.Repository.UpdateUserPreferences(ctx, userID, true, 2000); err != nil {
		t.Fatal(err)
	}
	principal, err := f.Repository.Authenticate(ctx, "pref-session-token", 3000, false)
	if err != nil || !principal.User.AllowNSFW {
		t.Fatalf("after enable principal=%+v err=%v", principal, err)
	}
	if err = f.Repository.UpdateUserPreferences(ctx, userID, false, 4000); err != nil {
		t.Fatal(err)
	}
	principal, err = f.Repository.Authenticate(ctx, "pref-session-token", 5000, false)
	if err != nil || principal.User.AllowNSFW {
		t.Fatalf("after disable principal=%+v err=%v", principal, err)
	}
}

func seedNSFWTags(t *testing.T, f testsupport.Fixture) (string, string) {
	t.Helper()
	ctx, userID := t.Context(), f.Principal.User.ID
	normalTagID, nsfwTagID := uuid.NewString(), uuid.NewString()
	nsfwTrue, nsfwFalse := true, false
	if err := f.Repository.WriteTag(ctx, normalTagID, userID, "RPG", nil, 0, 1000); err != nil {
		t.Fatal(err)
	}
	if err := f.Repository.WriteTag(ctx, nsfwTagID, userID, "Adult", &nsfwTrue, 0, 1000); err != nil {
		t.Fatal(err)
	}
	if err := f.Repository.WriteTag(ctx, nsfwTagID, userID, "R18", nil, 1, 2000); err != nil {
		t.Fatal(err)
	}
	nsfwTag, err := f.Repository.Tag(ctx, nsfwTagID)
	if err != nil || !nsfwTag.NSFW || nsfwTag.Name != "R18" {
		t.Fatalf("nsfw tag after nil update=%+v err=%v", nsfwTag, err)
	}
	if err = f.Repository.WriteTag(ctx, nsfwTagID, userID, "R18", &nsfwFalse, 2, 3000); err != nil {
		t.Fatal(err)
	}
	if err = f.Repository.WriteTag(ctx, nsfwTagID, userID, "R18", &nsfwTrue, 3, 4000); err != nil {
		t.Fatal(err)
	}
	return normalTagID, nsfwTagID
}

func seedNSFWGamesAndActivity(t *testing.T, f testsupport.Fixture, normalTagID, nsfwTagID string) (string, string) {
	t.Helper()
	ctx, userID := t.Context(), f.Principal.User.ID
	sfwGameID := f.Game.ID
	f.Game.Input.Title = "Alpha SFW"
	f.Game.Input.TagIDs = []string{normalTagID}
	f.Publish(t)

	nsfwGameID := uuid.NewString()
	nsfwGame := model.PreparedGame{
		ID: nsfwGameID, ContentHash: "nsfw-content-hash",
		Input: model.GameInput{
			PlatformInstanceID: f.DirectoryID, Title: "Beta NSFW",
			RuntimeConfig: json.RawMessage(`{"content":{"kind":"SINGLE_FILE","entryFile":"nsfw.nes"}}`),
			TagIDs:        []string{normalTagID, nsfwTagID},
		}, Files: []model.GameFile{{
			ID: uuid.NewString(), LogicalKey: "nsfw.nes", Role: "ROM",
			StorageKey: "unused-nsfw-key", SizeBytes: 3, SHA256: "nsfw-content-hash",
		}},
	}
	err := f.Repository.Transaction(ctx, func(tx *persistence.Repository) error {
		if createErr := tx.CreateGame(ctx, userID, nsfwGame, 1000); createErr != nil {
			return createErr
		}
		return tx.TransitionGame(ctx, nsfwGameID, "pending_review", "published", 1, 1000)
	})
	if err != nil {
		t.Fatal(err)
	}

	folderID := uuid.NewString()
	if err = f.Repository.WriteFolder(ctx, userID, folderID, "My Folder", 0, 1000); err != nil {
		t.Fatal(err)
	}
	for idx, gameID := range []string{sfwGameID, nsfwGameID} {
		if err = f.Repository.SetFavorite(ctx, userID, gameID, []string{folderID}, 1000+int64(idx)); err != nil {
			t.Fatal(err)
		}
		if err = f.Repository.RecordRunning(ctx, userID, gameID, 2000+int64(idx)); err != nil {
			t.Fatal(err)
		}
		slot := "slot-1"
		save := model.Save{
			ID: uuid.NewString(), UserID: userID, Game: model.Game{ID: gameID},
			Kind: "checkpoint", Name: "Save", Slot: &slot, StorageKey: "saves/" + gameID,
			PayloadHash: "hash-" + gameID, LastCommitID: uuid.NewString(), SizeBytes: 10,
			Extinfo: model.Extinfo{CoreID: "fceumm", ProviderID: "p", TargetID: "t"},
		}
		if err = f.Repository.WriteSave(ctx, save, 3000+int64(idx), true); err != nil {
			t.Fatal(err)
		}
	}
	return sfwGameID, nsfwGameID
}

func assertNSFWGamesAndLetters(t *testing.T, f testsupport.Fixture, sfwGameID, nsfwGameID string) {
	t.Helper()
	ctx, userID := t.Context(), f.Principal.User.ID
	gamesHidden, err := f.Repository.Games(ctx, userID, "published", model.Query{Limit: 10, IncludeNSFW: false})
	if err != nil {
		t.Fatal(err)
	}
	if gamesHidden.Total != 1 || len(gamesHidden.Items) != 1 || gamesHidden.Items[0].ID != sfwGameID {
		t.Fatalf("gamesHidden=%+v", gamesHidden)
	}
	gamesShown, err := f.Repository.Games(ctx, userID, "published", model.Query{Limit: 10, IncludeNSFW: true})
	if err != nil {
		t.Fatal(err)
	}
	if gamesShown.Total != 2 || len(gamesShown.Items) != 2 {
		t.Fatalf("gamesShown=%+v", gamesShown)
	}
	lettersHidden, err := f.Repository.GameLetters(ctx, userID, "published", model.Query{IncludeNSFW: false})
	if err != nil {
		t.Fatal(err)
	}
	if len(lettersHidden) != 1 || lettersHidden[0].Letter != "A" {
		t.Fatalf("lettersHidden=%+v", lettersHidden)
	}
	detail, err := f.Repository.GameDetail(ctx, userID, nsfwGameID, "published")
	if err != nil || detail.Game.ID != nsfwGameID {
		t.Fatalf("detail=%+v err=%v", detail, err)
	}
}

func assertNSFWCounts(t *testing.T, f testsupport.Fixture) {
	t.Helper()
	ctx, userID := t.Context(), f.Principal.User.ID
	countHidden, err := f.Repository.PublishedGameCount(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	countShown, err := f.Repository.PublishedGameCount(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if countHidden != 1 || countShown != 2 {
		t.Fatalf("counts hidden=%d shown=%d", countHidden, countShown)
	}
	dirsHidden, err := f.Repository.Directories(ctx, false, false)
	if err != nil {
		t.Fatal(err)
	}
	dirsShown, err := f.Repository.Directories(ctx, false, true)
	if err != nil {
		t.Fatal(err)
	}
	if dirsHidden[0].GameCount != 1 || dirsShown[0].GameCount != 2 {
		t.Fatalf("dirs hidden=%+v shown=%+v", dirsHidden, dirsShown)
	}
	foldersHidden, err := f.Repository.Folders(ctx, userID, false)
	if err != nil {
		t.Fatal(err)
	}
	foldersShown, err := f.Repository.Folders(ctx, userID, true)
	if err != nil {
		t.Fatal(err)
	}
	if foldersHidden[0].GameCount != 1 || foldersShown[0].GameCount != 2 {
		t.Fatalf("folders hidden=%+v shown=%+v", foldersHidden, foldersShown)
	}
}

func assertNSFWTags(t *testing.T, f testsupport.Fixture, normalTagID string) {
	t.Helper()
	ctx := t.Context()
	tagsHidden, err := f.Repository.Tags(ctx, model.Query{Limit: 10, IncludeNSFW: false})
	if err != nil {
		t.Fatal(err)
	}
	if tagsHidden.Total != 1 || len(tagsHidden.Items) != 1 ||
		tagsHidden.Items[0].ID != normalTagID || tagsHidden.Items[0].GameCount != 1 {
		t.Fatalf("tagsHidden=%+v", tagsHidden)
	}
	tagsShown, err := f.Repository.Tags(ctx, model.Query{Limit: 10, IncludeNSFW: true})
	if err != nil {
		t.Fatal(err)
	}
	if tagsShown.Total != 2 || len(tagsShown.Items) != 2 {
		t.Fatalf("tagsShown=%+v", tagsShown)
	}
}

func assertNSFWRecentAndSaves(t *testing.T, f testsupport.Fixture, nsfwGameID string) {
	t.Helper()
	ctx, userID := t.Context(), f.Principal.User.ID
	recentHidden, err := f.Repository.RecentGames(ctx, userID, model.Query{Limit: 10, IncludeNSFW: false})
	if err != nil {
		t.Fatal(err)
	}
	recentShown, err := f.Repository.RecentGames(ctx, userID, model.Query{Limit: 10, IncludeNSFW: true})
	if err != nil {
		t.Fatal(err)
	}
	if recentHidden.Total != 1 || recentShown.Total != 2 {
		t.Fatalf("recent hidden=%+v shown=%+v", recentHidden, recentShown)
	}
	savesHidden, err := f.Repository.Saves(ctx, userID, "", model.Query{Limit: 10, IncludeNSFW: false})
	if err != nil {
		t.Fatal(err)
	}
	savesShown, err := f.Repository.Saves(ctx, userID, "", model.Query{Limit: 10, IncludeNSFW: true})
	if err != nil {
		t.Fatal(err)
	}
	savesDetail, err := f.Repository.Saves(ctx, userID, nsfwGameID, model.Query{Limit: 10, IncludeNSFW: true})
	if err != nil {
		t.Fatal(err)
	}
	if savesHidden.Total != 1 || savesShown.Total != 2 || savesDetail.Total != 1 {
		t.Fatalf("saves hidden=%+v shown=%+v detail=%+v", savesHidden, savesShown, savesDetail)
	}
}

func assertNSFWRooms(t *testing.T, f testsupport.Fixture, sfwGameID, nsfwGameID string) {
	t.Helper()
	ctx, userID := t.Context(), f.Principal.User.ID
	if nsfw, err := f.Repository.GameHasNSFW(ctx, nsfwGameID); err != nil || !nsfw {
		t.Fatalf("GameHasNSFW(nsfw)=%v err=%v", nsfw, err)
	}
	if sfw, err := f.Repository.GameHasNSFW(ctx, sfwGameID); err != nil || sfw {
		t.Fatalf("GameHasNSFW(sfw)=%v err=%v", sfw, err)
	}
	room := model.Room{
		ID: uuid.NewString(), InviteCode: "NSFW2345", HostUserID: userID, HostRunID: uuid.NewString(),
		GameID: nsfwGameID, CoreID: "fceumm", Mode: model.RoomModeRemotePlay,
		Visibility: model.RoomVisibilityFriends, MaxPlayers: 2,
		Seats:  model.RoomSeats{Ports: []model.RoomSeat{{Port: 0, UserID: userID, AssignedAtMs: 1000}}},
		Status: model.RoomStatusOpen, Version: 1, CreatedAtMs: 1000, UpdatedAtMs: 1000,
	}
	if err := f.Repository.CreateRoom(ctx, room); err != nil {
		t.Fatal(err)
	}
	if hidden, err := f.Repository.OpenRooms(ctx, uuid.NewString(), "", false); err != nil || len(hidden) != 0 {
		t.Fatalf("OpenRooms hidden=%+v err=%v", hidden, err)
	}
	if shown, err := f.Repository.OpenRooms(ctx, uuid.NewString(), "", true); err != nil ||
		len(shown) != 1 || shown[0].ID != room.ID {
		t.Fatalf("OpenRooms shown=%+v err=%v", shown, err)
	}
	if _, err := f.Repository.RoomByInviteCode(ctx, room.InviteCode, false); err == nil {
		t.Fatalf("RoomByInviteCode must hide NSFW room when includeNSFW=false")
	}
	if got, err := f.Repository.RoomByInviteCode(ctx, room.InviteCode, true); err != nil || got.ID != room.ID {
		t.Fatalf("RoomByInviteCode shown=%+v err=%v", got, err)
	}
}

func assertDisplayNamePreservesSession(t *testing.T, f testsupport.Fixture) {
	t.Helper()
	ctx, userID := t.Context(), f.Principal.User.ID
	if err := f.Repository.CreateSession(ctx, uuid.NewString(), userID, "rename-session-token", 6000); err != nil {
		t.Fatal(err)
	}
	current, err := f.Repository.User(ctx, userID)
	if err != nil {
		t.Fatal(err)
	}
	current.DisplayName = "Renamed Admin"
	if err = f.Repository.UpdateUser(ctx, current, 7000); err != nil {
		t.Fatal(err)
	}
	if _, err = f.Repository.Authenticate(ctx, "rename-session-token", 8000, false); err != nil {
		t.Fatalf("rename displayName must not revoke session: %v", err)
	}
	current, err = f.Repository.User(ctx, userID)
	if err != nil {
		t.Fatal(err)
	}
	current.Role = "user"
	if err = f.Repository.UpdateUser(ctx, current, 9000); err != nil {
		t.Fatal(err)
	}
	if _, err = f.Repository.Authenticate(ctx, "rename-session-token", 10000, false); err == nil {
		t.Fatalf("role change must revoke existing session")
	}
}
