import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useToken } from "../lib/token";

/** The limits the saved token key gives, or null without a working one. */
export function useTokenLimits() {
  const token = useToken();
  const [state, setState] = useState({ token: null, limits: null });

  useEffect(() => {
    if (!token) return;
    const ctrl = new AbortController();
    // A rejected token is removed in lib/api.js; other failures just keep the normal limits.
    api.token(token, ctrl.signal).then(
      ({ limits }) => !ctrl.signal.aborted && setState({ token, limits }),
      () => {},
    );
    return () => ctrl.abort();
  }, [token]);

  return token && state.token === token ? state.limits : null;
}
