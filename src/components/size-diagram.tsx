import { sizes } from '@/lib/paper';
import styles from './product.module.css';

/** Both sizes laid over each other from the same corner, in millimetres. */
export function SizeDiagram() {
  const { a4, letter } = sizes;
  return (
    <svg
      className={styles.diagram}
      role="img"
      aria-label="US Letter is slightly wider than A4 and noticeably shorter."
      viewBox={`-1 -1 340 ${a4.height + 2}`}
    >
      <rect className={styles.a4} width={a4.width} height={a4.height} />
      <rect className={styles.letter} width={letter.width} height={letter.height} />
      <path d={`M${letter.width} 20h14M${a4.width} ${a4.height - 8}h20`} />
      <text x="236" y="26">
        US Letter
        <tspan x="236" dy="22">
          8.5 × 11 in
        </tspan>
      </text>
      <text x="236" y={a4.height - 24}>
        A4
        <tspan x="236" dy="22">
          210 × 297 mm
        </tspan>
      </text>
    </svg>
  );
}
