import { ScrollViewStyleReset } from 'expo-router/html';
import type { PropsWithChildren } from 'react';

/** The HTML shell for every statically rendered page (web only). */
export default function Root({ children }: PropsWithChildren) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <title>Abot · Send files</title>
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover" />
        <meta name="theme-color" content="#0F766E" />
        <meta name="description" content="Send files straight from your device. Nothing is uploaded." />
        <meta name="referrer" content="no-referrer" />
        <meta property="og:site_name" content="Abot" />
        <meta property="og:type" content="website" />
        <meta property="og:title" content="Abot — send files straight from your device" />
        <meta property="og:description" content="Nothing is uploaded. Files go directly to the people you share the link with." />
        <meta property="og:image" content="/og.png" />
        <meta name="twitter:card" content="summary_large_image" />
        <link rel="manifest" href="/manifest.json" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <ScrollViewStyleReset />
        <style dangerouslySetInnerHTML={{ __html: 'body{background:#F0FDFA}@media (prefers-color-scheme: dark){body{background:#0B1220}}' }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
