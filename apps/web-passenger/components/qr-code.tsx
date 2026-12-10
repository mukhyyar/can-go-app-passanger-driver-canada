import { encodeQrMatrix } from '../lib/qr';

/**
 * Renders a crisp, ISO-18004 compliant SVG QR code with a 4-module white quiet zone
 * so phone cameras lock onto store download links immediately.
 */
export function QrCodeSvg({
  value,
  size = 120,
  label,
}: {
  value: string;
  size?: number;
  label: string;
}) {
  const matrix = encodeQrMatrix(value);
  const quiet = 4;
  const total = matrix.length + quiet * 2;

  const commands: string[] = [];
  for (let r = 0; r < matrix.length; r += 1) {
    const row = matrix[r];
    for (let c = 0; c < row.length; c += 1) {
      if (row[c]) {
        commands.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }

  return (
    <svg
      viewBox={`0 0 ${total} ${total}`}
      width={size}
      height={size}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className="qr-svg"
    >
      <rect width={total} height={total} fill="#ffffff" />
      <path d={commands.join('')} fill="#111111" />
    </svg>
  );
}
