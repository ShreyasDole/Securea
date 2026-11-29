"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, type ApiUser, type Me } from "./api";

interface Ctx {
  users: ApiUser[];
  userId: string;
  me: Me | null;
  error: string | null;
  setUserId: (id: string) => void;
}

const UserContext = createContext<Ctx>({ users: [], userId: "U003", me: null, error: null, setUserId: () => {} });
const KEY = "securea.user";

/** Demo identity: pick which firm user you are. Real SSO replaces this; the backend already enforces the role. */
export function UserProvider({ children }: { children: React.ReactNode }) {
  const [userId, setId] = useState("U003");
  const [users, setUsers] = useState<ApiUser[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved) setId(saved);
    } catch {
      /* storage unavailable */
    }
  }, []);

  useEffect(() => {
    api<ApiUser[]>("/api/users", userId)
      .then((u) => setUsers(u.filter((x) => x.role_id !== "ROLE_ADMIN")))
      .catch((e) => setError(e.message));
  }, [userId]);

  useEffect(() => {
    setMe(null);
    api<Me>("/api/me", userId)
      .then((m) => {
        setMe(m);
        setError(null);
      })
      .catch((e) => setError(e.message));
  }, [userId]);

  const setUserId = useCallback((id: string) => {
    setId(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo(() => ({ users, userId, me, error, setUserId }), [users, userId, me, error, setUserId]);
  return <UserContext.Provider value={value}>{children}</UserContext.Provider>;
}

export const useUser = () => useContext(UserContext);
