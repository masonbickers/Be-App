import { ModelDate as Date } from '../profile/modelDate.js';
export function formatActivityDateLabel(value, now = Date.now()) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const today = new Date(now);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (other) => date.getFullYear() === other.getFullYear()
    && date.getMonth() === other.getMonth() && date.getDate() === other.getDate();
  const time = date.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit" });
  if (sameDay(today)) return `Today at ${time}`;
  if (sameDay(yesterday)) return `Yesterday at ${time}`;
  return `${date.toLocaleDateString("en-GB", { month: "long", day: "numeric", year: "numeric" })} at ${time}`;
}
