/**
 * Completed years of age on a date, both as YYYY-MM-DD: by the calendar, so
 * the age goes up on the birthday itself. Somebody born on 29 February has
 * their birthday on 1 March in other years.
 */
export function ageOn(dateOfBirth: string, date: string): number {
  const years = Number(date.slice(0, 4)) - Number(dateOfBirth.slice(0, 4));

  // Month and day compare as text.
  return date.slice(5) < dateOfBirth.slice(5) ? years - 1 : years;
}
