import { useEffect, useState } from "react";
import { useAdminKey } from "../lib/admin";
import { api } from "../lib/api";

/** What the saved admin key unlocks, or null without a working key. */
export function useAdminLimits() {
  const key = useAdminKey();
  const [state, setState] = useState({ key: null, limits: null });

  useEffect(() => {
    if (!key) return;
    const ctrl = new AbortController();
    // A rejected key is removed in lib/api.js; other failures just keep the normal limits.
    api.admin(key, ctrl.signal).then(
      ({ limits }) => !ctrl.signal.aborted && setState({ key, limits }),
      () => {},
    );
    return () => ctrl.abort();
  }, [key]);

  return key && state.key === key ? state.limits : null;
}
