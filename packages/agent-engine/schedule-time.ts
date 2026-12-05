import type { ScheduleDraft } from "../contracts/schedule";

const day = 24 * 60 * 60 * 1000;
const offset = 8 * 60 * 60 * 1000;
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;
const clockFormat = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const scheduleFrequencies = ["once", "daily", "workday", "weekly", "biweekly", "monthly", "semester", "interval"] as const;

export function emptySchedule(now = Date.now()): ScheduleDraft {
  return { name: "", prompt: "", expertId: "", skills: [],
    frequency: "weekly", clock: "08:30", startsOn: beijingDate(now), weekdays: [1], monthDay: 1,
    intervalDays: 3, semesterWeek: 1, semesterStarts: [], validity: "long", remind: false };
}

export function beijingDate(timestamp: number) {
  return new Date(timestamp + offset).toISOString().slice(0, 10);
}

export function beijingDateTime(timestamp: number) {
  return new Date(timestamp + offset).toISOString().slice(0, 16).replace("T", " ");
}

export function scheduledTimeText(now: number, plannedAt?: number) {
  return "当前北京时间：" + beijingDateTime(now) + "（Asia/Shanghai）。" +
    (plannedAt ? "本次执行计划时间：" + beijingDateTime(plannedAt) + "（Asia/Shanghai）。" : "") +
    "用户指令中的“今天”“本周”“现在”等相对时间，均以当前北京时间为准。";
}

function dateValue(value: string) {
  if (!dateFormat.test(value)) return NaN;
  const result = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(result) && new Date(result).toISOString().slice(0, 10) === value ? result : NaN;
}

function minuteOffset(clock: string) {
  const [hours, minutes] = clock.split(":").map(Number);
  return (hours * 60 + minutes) * 60 * 1000 - offset;
}

function monday(date: number) {
  return date - ((new Date(date).getUTCDay() + 6) % 7) * day;
}

export function validScheduleDates(draft: ScheduleDraft) {
  const start = dateValue(draft.startsOn);
  if (!scheduleFrequencies.includes(draft.frequency) || !Number.isFinite(start) || !clockFormat.test(draft.clock))
    throw Error("请填写有效的开始日期、重复规则和时间");
  if (!["long", "date", "count"].includes(draft.validity)) throw Error("有效期选项无效");
  if (draft.validity === "date" && (!draft.endsOn || !(dateValue(draft.endsOn) >= start)))
    throw Error("有效期截止日期不能早于开始日期");
  if (draft.validity === "count" && (!Number.isInteger(draft.limit) || draft.limit! < 1 || draft.limit! > 1000))
    throw Error("有效次数须为 1–1000");
  if (["weekly", "biweekly"].includes(draft.frequency) &&
      (!draft.weekdays.length || draft.weekdays.some((value) => !Number.isInteger(value) || value < 0 || value > 6)))
    throw Error("至少选择一个有效的星期");
  if (draft.frequency === "monthly" && (!Number.isInteger(draft.monthDay) || draft.monthDay < 1 || draft.monthDay > 31))
    throw Error("月内执行日须为 1–31 日");
  if (draft.frequency === "interval" && (!Number.isInteger(draft.intervalDays) || draft.intervalDays < 1 || draft.intervalDays > 365))
    throw Error("间隔须为 1–365 天");
  if (draft.frequency === "semester" &&
      (!Number.isInteger(draft.semesterWeek) || draft.semesterWeek < 1 || draft.semesterWeek > 20 ||
       !draft.semesterStarts.length || draft.semesterStarts.some((value) => !Number.isFinite(dateValue(value)))))
    throw Error("请填写实际开学日期和第 1–20 周");
}

export function nextScheduleAt(draft: ScheduleDraft, after: number, count = 0): number | undefined {
  if (draft.validity === "count" && count >= draft.limit!) return;
  const start = dateValue(draft.startsOn);
  const end = draft.validity === "date" && draft.endsOn ? dateValue(draft.endsOn) : Infinity;
  const at = minuteOffset(draft.clock);
  const accept = (value: number) => value >= start && value <= end && value + at > after;
  if (draft.frequency === "once") return accept(start) ? start + at : undefined;
  if (draft.frequency === "semester") {
    const term = draft.semesterStarts.map((date) => dateValue(date) + (draft.semesterWeek - 1) * 7 * day)
      .sort((a, b) => a - b).find(accept);
    return term === undefined ? undefined : term + at;
  }
  const from = Math.max(start, dateValue(beijingDate(after)));
  for (let value = from; value <= end && value <= from + 366 * day; value += day) {
    if (!accept(value)) continue;
    const local = new Date(value);
    const weekday = local.getUTCDay();
    switch (draft.frequency) {
      case "daily": return value + at;
      case "workday": if (weekday >= 1 && weekday <= 5) return value + at; break;
      case "weekly": if (draft.weekdays.includes(weekday)) return value + at; break;
      case "biweekly":
        if (draft.weekdays.includes(weekday) && (monday(value) - monday(start)) % (14 * day) === 0)
          return value + at;
        break;
      case "monthly": {
        const daysInMonth = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 0)).getUTCDate();
        if (local.getUTCDate() === Math.min(draft.monthDay, daysInMonth)) return value + at;
        break;
      }
      case "interval": if ((value - start) % (draft.intervalDays * day) === 0) return value + at; break;
    }
  }
}

const week = "日一二三四五六";
export function scheduleFrequency(draft: Pick<ScheduleDraft, "frequency" | "weekdays" | "monthDay" | "semesterWeek" | "intervalDays" | "startsOn">) {
  const names = draft.weekdays.map((n) => week[n]).join("、");
  switch (draft.frequency) {
    case "once": return draft.startsOn + " 单次";
    case "daily": return "每天";
    case "workday": return "工作日";
    case "weekly": return "每周" + names;
    case "biweekly": return "每两周 · 周" + names;
    case "monthly": return "每月 " + draft.monthDay + " 日";
    case "semester": return "开学第 " + draft.semesterWeek + " 周";
    case "interval": return "每 " + draft.intervalDays + " 天";
  }
}
