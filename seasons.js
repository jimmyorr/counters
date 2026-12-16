// Recurring annual seasonal date windows shared across Counters features.
// Windows use inclusive [month, day] pairs (1-indexed month) evaluated in device
// local time, and support year-end wrap-around (e.g., [12, 20] -> [1, 5]).

export const SEASONAL_WINDOWS = [
  {
    id: "holiday",
    label: "Holiday",
    start: [12, 15],
    end: [12, 31],
  },
];

/**
 * Check whether a local Date falls within an inclusive recurring [month, day]
 * annual window. Supports wrap-around windows where start > end.
 */
export function isDateInAnnualWindow(
  date,
  [startMonth, startDay],
  [endMonth, endDay],
) {
  const md = (date.getMonth() + 1) * 100 + date.getDate();
  const start = startMonth * 100 + startDay;
  const end = endMonth * 100 + endDay;
  return start <= end ? md >= start && md <= end : md >= start || md <= end;
}

/**
 * Resolve the active seasonal window for a given Date (device local time).
 * Supports an optional `?season=<id>` (or `?season=none`) URL override.
 */
export function resolveActiveSeason(
  date = new Date(),
  { search = typeof window !== "undefined" ? window.location.search : "" } = {},
) {
  const override = search
    ? new URLSearchParams(search).get("season")
    : null;
  if (override === "none" || override === "standard") {
    return null;
  }
  if (override) {
    const forced = SEASONAL_WINDOWS.find((season) => season.id === override);
    if (forced) return forced;
  }
  return (
    SEASONAL_WINDOWS.find((season) =>
      isDateInAnnualWindow(date, season.start, season.end),
    ) || null
  );
}

let cachedSessionSeason;

/**
 * Return the seasonal window locked in once for the current page load,
 * preventing midnight boundary drift across sessions within the same load.
 */
export function getSessionSeason() {
  if (cachedSessionSeason === undefined) {
    cachedSessionSeason = resolveActiveSeason(new Date());
  }
  return cachedSessionSeason;
}

/**
 * Convenience check for any feature wanting to gate seasonal behavior.
 */
export function isSeasonActive(seasonId) {
  return getSessionSeason()?.id === seasonId;
}
