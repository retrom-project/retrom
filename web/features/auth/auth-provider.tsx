"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { api, ApiError, configureClient, result } from "@/lib/api/client";
import { isRetryableHttpStatus, retryTransient } from "@/features/player/runtime/retry";
import { clearListScrollCache } from "@/lib/list-scroll-cache";
import { clearRuntimeCatalogCache } from "@/lib/runtime-catalog";
import { clearViewCache, syncViewCacheScope } from "@/lib/view-cache";
import type { Schema } from "@/lib/api/types";

export const FOREGROUND_AUTH_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

type AuthState = {
  context: Schema<"AuthContext"> | null;
  error: string;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  accept: (context: Schema<"AuthContext">) => void;
  updatePreferences: (allowNsfw: boolean) => Promise<void>;
};
const Auth = createContext<AuthState | null>(null);
export function AuthProvider({ children }: { children: ReactNode }) {
  const [context, setContext] = useState<Schema<"AuthContext"> | null>(null);
  const [error, setError] = useState("");
  const lastSyncAt = useRef(0);
  const syncGeneration = useRef(0);
  const mounted = useRef(false);
  const foregroundInFlight = useRef(false);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const accept = useCallback((value: Schema<"AuthContext">) => {
    syncGeneration.current += 1;
    lastSyncAt.current = Date.now();
    configureClient(value.csrfToken);
    syncViewCacheScope(value.user?.id ?? null, Boolean(value.user?.allowNsfw));
    setContext(value);
    setError("");
  }, []);
  const refresh = useCallback(() => {
    if (refreshInFlight.current) {
      return refreshInFlight.current;
    }
    const generation = syncGeneration.current;
    let pending: Promise<void> | null = null;
    pending = (async () => {
      try {
        const next = await retryTransient(
          async () => result(await api.GET("/api/v1/auth/context")),
          (failure) =>
            mounted.current &&
            syncGeneration.current === generation &&
            (!(failure instanceof ApiError) || isRetryableHttpStatus(failure.status)),
          undefined,
          [500, 1_500],
        );
        if (mounted.current && syncGeneration.current === generation) {
          accept(next);
        }
      } catch (failure) {
        if (mounted.current && syncGeneration.current === generation) {
          setError(
            failure instanceof Error ? failure.message : "无法确认账号状态。",
          );
        }
      } finally {
        if (refreshInFlight.current === pending) {
          refreshInFlight.current = null;
        }
      }
    })();
    refreshInFlight.current = pending;
    return pending;
  }, [accept]);
  const updatePreferences = useCallback(async (allowNsfw: boolean) => {
    const user = result(
      await api.PATCH("/api/v1/account/preferences", { body: { allowNsfw } }),
    );
    clearListScrollCache();
    clearViewCache();
    syncViewCacheScope(user.id, Boolean(user.allowNsfw));
    setContext((current) => (current ? { ...current, user } : current));
  }, []);
  const logout = useCallback(async () => {
    syncGeneration.current += 1;
    refreshInFlight.current = null;
    clearRuntimeCatalogCache();
    clearListScrollCache();
    clearViewCache();
    const response = await api.POST("/api/v1/auth/logout");
    if (response.error) {
      setError(response.error.message);
      return;
    }
    await refresh();
  }, [refresh]);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);
  const signedIn = Boolean(context?.user);
  useEffect(() => {
    if (!signedIn) {
      return;
    }
    let active = true;
    async function refreshForeground() {
      if (
        document.visibilityState !== "visible" ||
        foregroundInFlight.current ||
        Date.now() - lastSyncAt.current < FOREGROUND_AUTH_REFRESH_INTERVAL_MS
      ) {
        return;
      }
      foregroundInFlight.current = true;
      const generation = syncGeneration.current;
      try {
        const next = result(await api.GET("/api/v1/auth/context"));
        if (active && syncGeneration.current === generation) {
          accept(next);
        }
      } catch {
        // Keep active views intact across transient offline resumes; retry on the next resume.
      } finally {
        foregroundInFlight.current = false;
      }
    }
    const resume = () => {
      void refreshForeground();
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("online", resume);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("online", resume);
    };
  }, [accept, signedIn]);
  return (
    <Auth.Provider value={{ context, error, refresh, logout, accept, updatePreferences }}>
      {children}
    </Auth.Provider>
  );
}
export function useAuth() {
  const value = useContext(Auth);
  if (!value) {
    throw new Error("AuthProvider required");
  }
  return value;
}
