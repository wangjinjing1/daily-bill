import axios from "axios";
import dayjs, { Dayjs } from "dayjs";
import { api } from "./api";
import type { BillType } from "./types";

export type DirectoryItem = BillType & { isDefault: boolean };
export type DateRange = [Dayjs | null, Dayjs | null] | null;
export const formatDay = (date?: Dayjs | null) => date?.format("YYYY-MM-DD");
export const dateParams = (range: DateRange) => ({ start: formatDay(range?.[0]), end: formatDay(range?.[1]) });
export const todayRange = (): DateRange => [dayjs().startOf("day"), dayjs().startOf("day")];
export const yuan = (value: string | number) => Number(value).toLocaleString("zh-CN", { style: "currency", currency: "CNY" });

export function financeError(error: unknown) {
  if (axios.isAxiosError(error)) return error.response?.data?.message ?? "请求失败";
  return error instanceof Error ? error.message : "操作失败";
}

export async function exportFinance(kind: string, name: string, params: object) {
  let data: Blob;
  try {
    ({ data } = await api.get<Blob>(`/finance/exports/${kind}`, { params, responseType: "blob" }));
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.data instanceof Blob) {
      const payload = await error.response.data.text();
      const parsed = (() => { try { return JSON.parse(payload); } catch { return null; } })();
      throw new Error(typeof parsed?.message === "string" ? parsed.message : "导出失败");
    }
    throw error;
  }
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}-${dayjs().format("YYYY-MM-DD")}.xlsx`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
