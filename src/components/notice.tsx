import { Mat } from './mat';
import styles from './sheet.module.css';

export function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Mat>
      <section className={`${styles.sheet} ${styles.notice}`}>
        <h1>{title}</h1>
        {children}
      </section>
    </Mat>
  );
}
