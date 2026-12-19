import { getCoreAndNavScript } from './sections/coreAndNav';
import { getEventsAndActionsScript } from './sections/eventsAndActions';
import { getGatesAndSettingsScript } from './sections/gatesAndSettings';
import { getImprovementsInboxScript } from './sections/improvementsInbox';
import { getRunInspectorsScript } from './sections/runInspectors';

export function getAppScript(transport: 'http' | 'vscode'): string {
  return [
    getCoreAndNavScript(transport),
    getRunInspectorsScript(),
    getGatesAndSettingsScript(),
    getEventsAndActionsScript(),
    getImprovementsInboxScript(),
  ].join('\n');
}
