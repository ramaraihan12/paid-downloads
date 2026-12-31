import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BuyForm } from '@/components/buy-form';
import { Corner } from '@/components/corner';
import { Money } from '@/components/local';
import { Mat } from '@/components/mat';
import { SizeDiagram } from '@/components/size-diagram';
import styles from '@/components/product.module.css';
import sheet from '@/components/sheet.module.css';
import { findPaper, papers } from '@/lib/catalog';
import { currencies, type Currency } from '@/lib/money';

type Props = PageProps<'/[currency]/papers/[slug]'>;

export const dynamicParams = false;

export function generateStaticParams() {
  return currencies.flatMap((code) =>
    papers.map(({ slug }) => ({ currency: code.toLowerCase(), slug })),
  );
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const paper = findPaper((await params).slug);
  return { title: paper?.name, description: paper?.description };
}

export default async function Product({ params }: Props) {
  const { currency, slug } = await params;
  const paper = findPaper(slug);
  if (!paper) notFound();
  const code = currency.toUpperCase() as Currency;

  return (
    <Mat currency={code} path={`/papers/${slug}`}>
      <div className={styles.columns}>
        <Corner
          slug={slug}
          className={styles.preview}
          alt={`The top of an A4 sheet of ${paper.name.toLowerCase()}, ${paper.ruling}`}
        />
        <div className={styles.side}>
          <section className={sheet.sheet}>
            <h1>{paper.name}</h1>
            <p className={styles.terms}>
              {paper.ruling}
              <strong>
                <Money amount={paper.prices[code]} currency={code} />
              </strong>
            </p>
            <p>{paper.description}</p>
            <BuyForm paper={paper} currency={code} />
            <h2>One PDF, two pages</h2>
            <p>
              Page 1 is A4 and page 2 is US Letter. Print the one that matches your paper at 100%,
              with no scaling, and the ruling comes out at its exact size.
            </p>
            <SizeDiagram />
          </section>
          <Link className={styles.back} href={`/${currency}`}>
            All six papers
          </Link>
        </div>
      </div>
    </Mat>
  );
}
