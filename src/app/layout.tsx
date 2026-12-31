import type { Metadata } from 'next';
import { Barlow, Barlow_Condensed } from 'next/font/google';
import './globals.css';

const text = Barlow({ subsets: ['latin'], weight: ['400', '600'], variable: '--font-text' });
const label = Barlow_Condensed({
  subsets: ['latin'],
  weight: ['500', '600'],
  variable: '--font-label',
});

export const metadata: Metadata = {
  title: { default: 'Feint & Margin', template: '%s | Feint & Margin' },
  description: 'Ruled paper to print yourself, in A4 and US Letter.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${text.variable} ${label.variable}`}>
      <body>
        <a className="skip" href="#content">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
