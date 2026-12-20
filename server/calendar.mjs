import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createCalendarCore} from '../public/calendar-core.js';
export {calendarIntent} from '../public/calendar-core.js';

export function createCalendar({dataDir,readJSON,writeJSON,now=Date.now}){
  return createCalendarCore({file:join(dataDir,'calendar.json'),readJSON,writeJSON,randomUUID,now});
}
