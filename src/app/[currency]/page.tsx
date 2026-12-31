import type { Metadata } from 'next';
import Link from 'next/link';
import { Corner } from '@/components/corner';
import styles from '@/components/home.module.css';
import { Money } from '@/components/local';
import { Mat } from '@/components/mat';
import { papers } from '@/lib/catalog';
import { currencies, type Currency } from '@/lib/money';

export const dynamicParams = false;

export const metadata: Metadata = {
  title: { absolute: 'Feint & Margin: printable paper, in A4 and US Letter' },
};

export function generateStaticParams() {
  return currencies.map((code) => ({ currency: code.toLowerCase() }));
}

export default async function Home({ params }: PageProps<'/[currency]'>) {
  const { currency } = await params;
  const code = currency.toUpperCase() as Currency;
  return (
    <Mat currency={code}>
      <div className={styles.intro}>
        <h1>Printable paper, in A4 and US Letter</h1>
        <p>Six rulings, each sold as a PDF that you can print as often as you like.</p>
      </div>
      <ul className={styles.sheets}>
        {papers.map((paper) => (
          <li key={paper.slug} className={styles.card}>
            <Corner slug={paper.slug} className={styles.corner} />
            <div className={styles.label}>
              <h2>
                <Link href={`/${currency}/papers/${paper.slug}`}>{paper.name}</Link>
              </h2>
              <p>{paper.ruling}</p>
              <p className={styles.price}>
                <Money amount={paper.prices[code]} currency={code} />
              </p>
            </div>
          </li>
        ))}
      </ul>
    </Mat>
  );
}
