import Link from 'next/link';
import { currencies, type Currency } from '@/lib/money';
import styles from './mat.module.css';

type Props = {
  currency?: Currency;
  /** Where the currency links lead, after the currency. */
  path?: string;
  children: React.ReactNode;
};

export function Mat({ currency, path = '', children }: Props) {
  return (
    <div className={styles.mat}>
      <Rulers />
      <div className={styles.field}>
        <header className={styles.header}>
          <Link className={styles.name} href={`/${(currency ?? 'USD').toLowerCase()}`}>
            Feint &amp; Margin
          </Link>
          {currency && (
            <nav className={styles.currencies} aria-label="Currency">
              {currencies.map((code) => (
                <Link
                  key={code}
                  href={`/${code.toLowerCase()}${path}`}
                  aria-current={code === currency ? 'true' : undefined}
                >
                  {code}
                </Link>
              ))}
            </nav>
          )}
          {/* Rendered per request, so prefetching it from every page would cost a function call. */}
          <Link className={styles.orders} href="/orders" prefetch={false}>
            Your orders
          </Link>
        </header>
        <main id="content" tabIndex={-1} className={styles.main}>
          {children}
        </main>
        <footer className={styles.footer}>
          <p>
            A demo shop. Payments run against a built-in test provider, so nothing is ever charged.
          </p>
          <a href="https://github.com/ramaraihan12/paid-downloads">Source code</a>
        </footer>
      </div>
    </div>
  );
}

function Rulers() {
  return (
    <>
      <svg className={styles.centimetres} aria-hidden="true">
        <pattern id="cm" width="10mm" height="8mm" patternUnits="userSpaceOnUse">
          {Array.from({ length: 10 }, (_, mm) => (
            <line
              key={mm}
              x1={`${mm + 0.15}mm`}
              x2={`${mm + 0.15}mm`}
              y1={mm === 0 ? '4.5mm' : mm === 5 ? '5.5mm' : '6.5mm'}
              y2="8mm"
            />
          ))}
        </pattern>
        <rect width="100%" height="100%" fill="url(#cm)" />
        {Array.from({ length: 34 }, (_, cm) => (
          <text key={cm} x={`${cm * 10 + 1}mm`} y="4.5mm">
            {cm}
          </text>
        ))}
      </svg>
      <svg className={styles.inches} aria-hidden="true">
        <pattern id="inch" width="8mm" height="1in" patternUnits="userSpaceOnUse">
          {Array.from({ length: 8 }, (_, eighth) => (
            <line
              key={eighth}
              y1={`${eighth / 8 + 0.006}in`}
              y2={`${eighth / 8 + 0.006}in`}
              x1={eighth === 0 ? '3.5mm' : eighth === 4 ? '5mm' : '6.5mm'}
              x2="8mm"
            />
          ))}
        </pattern>
        <rect width="100%" height="100%" fill="url(#inch)" />
        {Array.from({ length: 60 }, (_, inch) => (
          <text key={inch} x="1mm" y={`${inch}in`} dy="4mm">
            {inch}
          </text>
        ))}
      </svg>
    </>
  );
}
