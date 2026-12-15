import QRCode from 'qrcode';
import { useMemo } from 'react';
import Svg, { Path, Rect } from 'react-native-svg';
import { t } from '../i18n';

/** QR code drawn with react-native-svg, so it works on web and (later) Android. */
export function QR({ value, size = 220, fg = '#0F172A', bg = '#FFFFFF' }: { value: string; size?: number; fg?: string; bg?: string }) {
  const { n, d } = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    let path = '';
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) if (qr.modules.get(x, y)) path += `M${x} ${y}h1v1h-1z`;
    }
    return { n: count, d: path };
  }, [value]);
  const pad = 2;
  return (
    <Svg width={size} height={size} viewBox={`${-pad} ${-pad} ${n + pad * 2} ${n + pad * 2}`} accessibilityRole="image" accessibilityLabel={t('QR code for the share link')}>
      <Rect x={-pad} y={-pad} width={n + pad * 2} height={n + pad * 2} fill={bg} />
      <Path d={d} fill={fg} />
    </Svg>
  );
}
