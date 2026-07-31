import { Moon, Rows3, Sun } from 'lucide-react';
import { Button } from '../components/Button';
import { copy } from '../lib/copy';
import type { Density, Theme } from '../lib/types';
import styles from './TopBar.module.css';

interface TopBarProps {
  sourceName: string | null;
  connected: boolean;
  theme: Theme;
  density: Density;
  onToggleTheme: () => void;
  onToggleDensity: () => void;
}

export function TopBar({ sourceName, connected, theme, density, onToggleTheme, onToggleDensity }: TopBarProps) {
  return (
    <header className={styles.bar}>
      <div className={styles.brand}>
        <span className={styles.mark} aria-hidden="true">
          <span className={`${styles.ear} ${styles.earLeft}`} />
          <span className={`${styles.ear} ${styles.earRight}`} />
          <span className={styles.pupil} />
        </span>
        <span className={styles.name}>{copy.app.name}</span>
      </div>

      {sourceName && (
        <span className={styles.source}>
          {connected && <span className={styles.live} aria-hidden="true" />}
          {copy.topbar.sourcePrefix} {sourceName}
        </span>
      )}

      <div className={`${styles.spacer} ${styles.toggles}`}>
        <Button
          size="sm"
          variant="ghost"
          onClick={onToggleDensity}
          icon={<Rows3 size={14} strokeWidth={1.5} aria-hidden="true" />}
          aria-label={copy.topbar.density.label}
          title={copy.topbar.density.label}
        >
          {density === 'compact' ? copy.topbar.density.compact : copy.topbar.density.comfortable}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={onToggleTheme}
          icon={
            theme === 'dark' ? (
              <Moon size={14} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <Sun size={14} strokeWidth={1.5} aria-hidden="true" />
            )
          }
          aria-label={copy.topbar.theme.label}
          title={copy.topbar.theme.label}
        >
          {theme === 'dark' ? copy.topbar.theme.dark : copy.topbar.theme.light}
        </Button>
      </div>
    </header>
  );
}
