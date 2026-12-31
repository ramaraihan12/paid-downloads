import Image from 'next/image';
import styles from './corner.module.css';

type Props = { slug: string; className?: string; alt?: string };

/** The top left of an A4 sheet, at the scale of the mat. A smaller box shows less of it. */
export function Corner({ slug, className, alt = '' }: Props) {
  return (
    <div className={`${styles.corner} ${className}`}>
      <Image
        src={`/papers/${slug}.svg`}
        alt={alt}
        width={210}
        height={200}
        loading="eager"
        unoptimized
      />
    </div>
  );
}
