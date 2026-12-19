import { getLayoutStyles } from './styles/layout';
import { getTokenStyles } from './styles/tokens';
import { getViewStyles } from './styles/views';

export function getUiStyles(): string {
  return [getTokenStyles(), getLayoutStyles(), getViewStyles()].join('\n');
}
