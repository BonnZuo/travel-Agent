export function invalidDate(message) {
  const error = new Error(message); error.status = 400; error.code = "VALIDATION_ERROR"; return error;
}

export function dateForDay(startDate, dayNumber) {
  if (!startDate) return undefined;
  if (typeof startDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw invalidDate("startDate must use YYYY-MM-DD");
  const date = new Date(`${startDate}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().split("T")[0] !== startDate) throw invalidDate("startDate is invalid");
  if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > 30) throw invalidDate("day number must be between 1 and 30");
  date.setUTCDate(date.getUTCDate() + dayNumber - 1);
  const result = date.toISOString().split("T")[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) throw invalidDate("travel dates exceed the supported calendar range");
  return result;
}
