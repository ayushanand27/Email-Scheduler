import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { api } from "./lib/api";
import type { User } from "./lib/types";
import { Spinner } from "./components/ui";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import Compose from "./pages/Compose";
import Webhooks from "./pages/Webhooks";

/** Who is logged in, shared with every component through React context. */
interface AuthState {
  user: User | null;
  logout: () => Promise<void>;
}
const AuthContext = createContext<AuthState>({ user: null, logout: async () => {} });
export const useAuth = () => useContext(AuthContext);

/** Root component: loads the session once, then routes between Login, Dashboard and Compose. */
export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api
      .me()
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  const logout = useCallback(async () => {
    await api.logout().catch(() => {});
    setUser(null);
  }, []);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Spinner className="h-8 w-8" />
      </div>
    );
  }

  const guard = (el: ReactNode) => (user ? el : <Navigate to="/" replace />);
  return (
    <AuthContext.Provider value={{ user, logout }}>
      <Routes>
        <Route path="/" element={user ? <Navigate to="/dashboard" replace /> : <Login />} />
        <Route path="/dashboard" element={guard(<Dashboard />)} />
        <Route path="/compose" element={guard(<Compose />)} />
        <Route path="/webhooks" element={guard(<Webhooks />)} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthContext.Provider>
  );
}
