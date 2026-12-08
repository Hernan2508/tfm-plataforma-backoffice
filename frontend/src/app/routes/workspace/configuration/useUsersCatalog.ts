import { useMemo, useState } from "react";
import { api, type Master, type Me } from "../../../../shared/api/accessClient";
import { permissionsKey } from "../../../../shared/access/permissions";
import { configurationKey } from "../../../../shared/access/configuration";
import { useLoad } from "../../../../shared/hooks/useLoad";
import { catalogApi } from "../../../../features/catalog/api";
export function useUsersCatalog(me: Me) {
  const [revision, setRevision] = useState(0);
  const context = JSON.stringify([
    me.user.id,
    me.user.scope_id,
    api.sessionGeneration(),
    permissionsKey(me),
    configurationKey(me),
  ]);
  const available = me.capabilities.some((grant) =>
    grant.capability.startsWith("masters."),
  );
  const source = useMemo(() => {
    let cached: { results: Master[] } | undefined;
    let pending: Promise<{ results: Master[] }> | undefined;
    return {
      context,
      revision,
      load: () => {
        if (cached) return Promise.resolve(cached);
        pending ??= catalogApi
          .masters()
          .then((value) => {
            cached = value;
            return value;
          })
          .finally(() => {
            pending = undefined;
          });
        return pending;
      },
    };
  }, [context, revision]);
  const loaded = useLoad(
    JSON.stringify(["users-master-catalog", source.context, source.revision]),
    () => (available ? source.load() : Promise.resolve(undefined)),
    { preserveDataWithin: context },
  );
  const reload = () => setRevision((value) => value + 1);
  return {
    load: source.load,
    reload,
    projection: {
      masters: loaded.data?.results ?? [],
      busy: available && loaded.busy,
      error: loaded.error,
      available,
      reload,
    },
  };
}
