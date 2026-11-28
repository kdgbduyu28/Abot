import { ScrollViewStyleReset } from 'expo-router/html';
import type { PropsWithChildren } from 'react';

/** The HTML shell for every statically rendered page (web only). */
export default function Root({ children }: PropsWithChildren) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover" />
        <meta name="theme-color" content="#0F766E" />
        <meta name="description" content="Send files straight from your device. Nothing is uploaded." />
        <meta name="referrer" content="no-referrer" />
        <meta property="og:site_name" content="Abot" />
        <meta property="og:type" content="website" />
        <ScrollViewStyleReset />
        <style dangerouslySetInnerHTML={{ __html: 'body{background:#F0FDFA}@media (prefers-color-scheme: dark){body{background:#0B1220}}' }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
