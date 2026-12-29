import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { Providers } from '../components/providers';
import './globals.css';

// Kept in the project: downloading it from Google made deploys fail at random.
const roboto = localFont({
  src: './fonts/roboto-latin.woff2',
  weight: '100 900',
});

export const metadata: Metadata = {
  title: 'CAN-RIDE — Your marketplace for every ride',
  description:
    'Marketplace transfers: compare driver offers, see the car before you pay, and choose price, vehicle, and driver.',
  icons: { icon: '/brand/can-ride-mark.png' },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className={roboto.className}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
