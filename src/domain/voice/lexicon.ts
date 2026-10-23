import type { Weekday } from '../types';

/**
 * Locale lexicons for the command parser. English is the supported language;
 * the Hinglish entries are an early, partial extension that shows how more
 * languages plug in (romanized Hindi as produced by speech recognizers).
 */
export interface Lexicon {
  today: string[];
  tonight: string[];
  tomorrow: string[];
  /** Words that mean either yesterday or tomorrow depending on context (Hindi "kal"). */
  yesterdayOrTomorrow: string[];
  dayAfterTomorrow: string[];
  yesterday: string[];
  weekdays: Record<string, Weekday>;
  months: Record<string, number>;
  morning: string[];
  afternoonEvening: string[];
  numbers: Record<string, number>;
  /** Postfix time marker, e.g. "3 baje". */
  oClock: string[];
}

export const LEXICON: Lexicon = {
  today: ['today', 'aaj'],
  tonight: ['tonight', 'aaj raat'],
  tomorrow: ['tomorrow', 'tmrw', 'tomorow'],
  yesterdayOrTomorrow: ['kal'],
  dayAfterTomorrow: ['day after tomorrow', 'parso', 'parson'],
  yesterday: ['yesterday'],
  weekdays: {
    monday: 'MO', mon: 'MO', somvar: 'MO', somwar: 'MO',
    tuesday: 'TU', tue: 'TU', tues: 'TU', mangalvar: 'TU', mangalwar: 'TU',
    wednesday: 'WE', wed: 'WE', budhvar: 'WE', budhwar: 'WE',
    thursday: 'TH', thu: 'TH', thurs: 'TH', guruvar: 'TH', guruwar: 'TH',
    friday: 'FR', fri: 'FR', shukravar: 'FR', shukrawar: 'FR',
    saturday: 'SA', sat: 'SA', shanivar: 'SA', shaniwar: 'SA',
    sunday: 'SU', sun: 'SU', ravivar: 'SU', raviwar: 'SU', itwar: 'SU',
  },
  months: {
    january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5,
    june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8, september: 9, sep: 9, sept: 9,
    october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
  },
  morning: ['in the morning', 'morning', 'subah'],
  afternoonEvening: ['in the afternoon', 'in the evening', 'at night', 'afternoon', 'evening', 'tonight', 'shaam', 'sham', 'dopahar', 'raat'],
  numbers: {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, fortyfive: 45,
    ek: 1, do: 2, teen: 3, char: 4, paanch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10, gyarah: 11, barah: 12,
  },
  oClock: ['baje', "o'clock", 'oclock'],
};
