import { useId } from 'react';
import type { CloudCover } from '../../shared/types';

// Each bank has a sunlit crown and a lower, shaded fold. The layouts show
// reported sky cover, not a prediction of cloud type, thickness or location.
const banks = {
  high: [
    'M1 31Q1 24 11 24Q14 15 25 18C28 11 35 9 41 11C48 -2 70 1 73 17Q82 14 86 24C100 22 105 38 89 38Q81 41 72 39Q61 43 49 40Q38 44 26 39Q1 42 1 31Z',
    'M9 36Q10 29 20 30C25 21 36 20 42 25Q54 13 66 27Q76 23 80 31Q88 30 91 36Q77 40 65 38Q55 42 45 38Q31 42 23 37Q14 39 9 36Z',
  ],
  low: [
    'M1 33Q2 26 13 27Q16 18 26 21C33 8 48 7 57 18Q65 13 71 22Q81 19 85 28C99 27 107 39 84 38Q73 42 60 39Q47 43 34 39Q23 42 18 38Q1 40 1 33Z',
    'M14 36Q18 30 28 32Q35 22 47 29C52 22 67 23 70 32Q78 30 82 36Q67 40 55 37Q41 41 31 37Q22 39 14 36Z',
  ],
  rolling: [
    'M1 32Q1 24 11 24C11 17 22 13 30 17C37 4 55 3 60 14Q73 8 80 23Q91 21 92 29Q100 30 99 35Q97 40 79 39Q69 43 57 39Q42 43 32 39Q20 42 13 38Q1 39 1 32Z',
    'M6 35Q11 28 20 30Q26 21 37 26C45 16 58 20 63 29Q70 24 78 32Q86 30 90 37Q77 40 66 37Q52 41 40 38Q25 40 17 36Q10 37 6 35Z',
  ],
};

// All profiles share the same 300-unit sky. Only OVC has no breaks.
type Bank = [shape: keyof typeof banks, x: number, y: number, width: number, height: number];
const layouts: Partial<Record<CloudCover, Bank[]>> = {
  FEW: [['high', 63, 11, 43, 26], ['low', 202, 10, 25, 19]],
  SCT: [['low', 18, 10, 42, 27], ['high', 104, 2, 62, 34], ['rolling', 231, 10, 40, 28]],
  BKN: [['high', 3, 4, 74, 36], ['low', 54, 7, 72, 35], ['rolling', 87, 3, 76, 39], ['low', 187, 10, 37, 26], ['high', 244, 6, 53, 31]],
  OVC: [
    ['high', 39, 0, 95, 41], ['rolling', 173, -2, 100, 44], ['low', 87, 0, 106, 39],
    ['rolling', 0, 8, 83, 36], ['low', 212, 4, 88, 39], ['high', 131, 4, 105, 44],
    ['low', 49, 8, 106, 39],
  ],
};

export function CloudProfile({ cover }: { cover: CloudCover }) {
  const id = useId().replace(/:/g, '');
  const layout = layouts[cover];
  if (!layout && cover !== 'VV') return null;
  return (
    <svg className="cloud-profile" data-cover={cover} viewBox="0 0 300 50" preserveAspectRatio="none" aria-hidden="true">
      {cover === 'VV' ? (
        <g fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
          <path opacity=".48" d="M42 14Q69 7 105 13T174 13T259 12M76 37Q112 31 150 37T230 37" />
          <path opacity=".85" d="M13 26Q52 19 87 25T168 25T247 24T287 25" />
        </g>
      ) : (
        <>
          <defs>
            <linearGradient id={id + '-crown'} x2="0" y2="1">
              <stop stopColor="var(--cloud-lit)" />
              <stop offset=".46" stopColor="var(--cloud-mid)" />
              <stop offset="1" stopColor="var(--cloud-base)" />
            </linearGradient>
            <linearGradient id={id + '-fold'} x2="0" y2="1">
              <stop stopColor="var(--cloud-lit)" stopOpacity=".72" />
              <stop offset="1" stopColor="var(--cloud-mid)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {layout?.map(([shape, x, y, width, height], i) => (
            <g key={i} transform={`translate(${x} ${y}) scale(${width / 100} ${height / 44})`}>
              <path d={banks[shape][0]} fill={`url(#${id}-crown)`} stroke="var(--cloud-edge)" strokeWidth=".8" vectorEffect="non-scaling-stroke" />
              <path d={banks[shape][1]} fill={`url(#${id}-fold)`} />
            </g>
          ))}
        </>
      )}
    </svg>
  );
}
