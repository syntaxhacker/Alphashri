export type {
  Stock,
  SummaryItem,
  ProfileFilter,
  ProfileMeta,
  ScreenerData,
  ScreenerOption,
  ChangeNotification,
  NotifFilter,
  SortDirection,
} from "../../types";

export interface ProfileFilterDef {
  key: string;
  label: string;
  type: "number" | "select";
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
}

export type { ColumnDef, FormattedCell } from "./columns";

export interface ScreenerEmptyProps {
  message?: string;
}

export interface ScreenerLoadingProps {
  message?: string;
}
