"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { getToken, logout } from "./auth-token";
import { api, type ApiUser, type Me } from "./api";

interface Ctx {
  users: ApiUser[];
  userId: string;
  me: Me | null;
  error: string | null;
  /** True once the saved sign-in has been read from the browser (avoids a redirect flash on load). */
  ready: boolean;
  signedIn: boolean;
  setUserId: (id: string) => void;
  signIn: (id: string) => void;
  signOut: () => void;
}

const UserContext = createContext<Ctx>({
  users: [], userId: "U003", me: null, error: null, ready: false, signedIn: false,
  setUserId: () => {}, signIn: () => {}, signOut: () => {},
});
const KEY = "securea.user";

/** Demo identity: sign in as one of the firm's users. Real SSO replaces this; the backend already enforces the role. */
export function UserProvider({ children }: { children: React.ReactNode }) {
  const [userId, setId] = useState("U003");
  const [signedIn, setSignedIn] = useState(false);
  const [ready, setReady] = useState(false);
  const [users, setUsers] = useState<ApiUser[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved && getToken()) {
        setId(saved);
        setSignedIn(true);
      }
    } catch {
      /* storage unavailable: the user signs in again each visit */
    }
    setReady(true);
  }, []);

  useEffect(() => {
    api<ApiUser[]>("/api/users", userId)
      .then((u) => setUsers(u.filter((x) => x.role_id !== "ROLE_ADMIN")))
      .catch((e) => setError(e.message));
  }, [userId]);

  useEffect(() => {
    if (!signedIn) {
      setMe(null);
      return;
    }
    setMe(null);
    api<Me>("/api/me", userId)
      .then((m) => {
        setMe(m);
        setError(null);
      })
      .catch((e) => setError(e.message));
  }, [userId, signedIn]);

  const signIn = useCallback((id: string) => {
    setId(id);
    setSignedIn(true);
    try {
      localStorage.setItem(KEY, id);
    } catch {
      /* ignore */
    }
  }, []);

  const signOut = useCallback(() => {
    void logout();
    setSignedIn(false);
    setMe(null);
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo(
    () => ({ users, userId, me, error, ready, signedIn, setUserId: signIn, signIn, signOut }),
    [users, userId, me, error, ready, signedIn, signIn, signOut],
  );
  return <UserContext.Provider value={value}>{children}</UserContext.Provider>;
}

export const useUser = () => useContext(UserContext);
