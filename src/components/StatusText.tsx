import {getStatusTone, getToneClass, humanizeStatus} from '../lib/format';

interface StatusTextProps {
  value: string | null | undefined;
  label?: string;
}

export function StatusText({value, label}: StatusTextProps) {
  const tone = getStatusTone(value);
  const text = label || humanizeStatus(value);
  return <span className={`font-medium whitespace-nowrap ${getToneClass(tone)}`}>{text}</span>;
}
