import { Download } from 'lucide-react';
import { Button } from '../components/Button';
import { Chip } from '../components/Chip';
import { Field, Select, TextInput } from '../components/Field';
import { Overline, Panel, PanelHeader } from '../components/Panel';
import { copy } from '../lib/copy';
import { fromDateTimeLocal, toDateTimeLocal } from '../lib/format';
import { PRESETS } from '../lib/presets';
import { SEVERITIES } from '../lib/severity';
import type { Severity } from '../lib/severity';
import type { FetchStatus, PublicEnvironment } from '../lib/types';
import styles from './Controls.module.css';

interface ControlsProps {
  environments: PublicEnvironment[];
  environment: string;
  onEnvironment: (id: string) => void;
  services: string[];
  service: string;
  onService: (service: string) => void;
  start: number;
  end: number;
  onRange: (start: number, end: number) => void;
  activePreset: number | null;
  onPreset: (minutes: number) => void;
  excluded: Severity[];
  onToggleExcluded: (severity: Severity) => void;
  busy: boolean;
  onFetch: () => void;
  status: FetchStatus | null;
}

export function Controls({
  environments,
  environment,
  onEnvironment,
  services,
  service,
  onService,
  start,
  end,
  onRange,
  activePreset,
  onPreset,
  excluded,
  onToggleExcluded,
  busy,
  onFetch,
  status,
}: ControlsProps) {
  return (
    <Panel>
      <PanelHeader>
        <Overline>{copy.controls.legend}</Overline>
        <div className={styles.presets}>
          {PRESETS.map((p) => (
            <Chip key={p.key} pressed={activePreset === p.minutes} onClick={() => onPreset(p.minutes)}>
              {copy.controls.presets[p.key]}
            </Chip>
          ))}
        </div>
      </PanelHeader>

      <div className={styles.grid}>
        {/* A single-source setup should not grow a picker with nothing to choose. */}
        <Field label={copy.controls.environment} hidden={environments.length < 2}>
          {(id) => (
            <Select
              id={id}
              value={environment}
              onChange={(e) => onEnvironment(e.target.value)}
              options={environments.map((e) => ({ value: e.id, label: e.label || e.id }))}
            />
          )}
        </Field>

        <Field label={copy.controls.from}>
          {(id) => (
            <TextInput
              id={id}
              type="datetime-local"
              value={toDateTimeLocal(start)}
              onChange={(e) => onRange(fromDateTimeLocal(e.target.value), end)}
            />
          )}
        </Field>

        <Field label={copy.controls.to}>
          {(id) => (
            <TextInput
              id={id}
              type="datetime-local"
              value={toDateTimeLocal(end)}
              onChange={(e) => onRange(start, fromDateTimeLocal(e.target.value))}
            />
          )}
        </Field>

        <Field label={copy.controls.service}>
          {(id) => (
            <Select
              id={id}
              value={service}
              placeholder={copy.controls.allServices}
              onChange={(e) => onService(e.target.value)}
              options={services.map((s) => ({ value: s, label: s }))}
            />
          )}
        </Field>
      </div>

      <div className={styles.row}>
        <Overline>{copy.controls.excluded}</Overline>
        <div className={styles.severities}>
          {SEVERITIES.map((s) => (
            <Chip
              key={s}
              pressed={excluded.includes(s)}
              onClick={() => onToggleExcluded(s)}
              title={copy.controls.excludedHint}
            >
              {s.toLowerCase()}
            </Chip>
          ))}
        </div>
        <span className={styles.action}>
          <Button
            variant="primary"
            busy={busy}
            onClick={onFetch}
            icon={<Download size={14} strokeWidth={1.5} aria-hidden="true" />}
          >
            {busy ? copy.controls.fetching : copy.controls.fetch}
          </Button>
        </span>
      </div>

      <p
        className={[
          styles.status,
          status?.kind === 'ok' ? styles.statusOk : '',
          status?.kind === 'error' ? styles.statusError : '',
        ]
          .filter(Boolean)
          .join(' ')}
        role="status"
      >
        {status?.message}
        {status?.query && (
          <span className={styles.query}>
            {copy.fetchResult.query}: {status.query}
          </span>
        )}
      </p>
    </Panel>
  );
}
