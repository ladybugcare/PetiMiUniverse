import { useEffect, useState } from 'react';
import { hubClinicSettingsApi } from '../api/hubClinicSettingsApi';

/** Default `true` (comportamento atual) enquanto carrega ou se a leitura falhar. */
export function useGuardianCpfRequired(clinicId: string | null | undefined): boolean {
  const [required, setRequired] = useState(true);

  useEffect(() => {
    if (!clinicId) {
      setRequired(true);
      return;
    }
    let cancelled = false;
    void hubClinicSettingsApi
      .get(clinicId)
      .then((res) => {
        if (!cancelled) setRequired(res.settings.guardian_cpf_required !== false);
      })
      .catch(() => {
        if (!cancelled) setRequired(true);
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId]);

  return required;
}
