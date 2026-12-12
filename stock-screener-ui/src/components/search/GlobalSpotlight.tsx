import { SpotlightPalette } from "./SpotlightPalette";
import type { SpotlightIndex, SpotlightItem } from "./spotlightTypes";

export interface GlobalSpotlightProps {
  open: boolean;
  universe: "india" | "usa";
  index: SpotlightIndex | null;
  recents?: SpotlightItem[];
  onClose: () => void;
  onNavigate: (path: string) => void;
  onOpenSymbol: (item: SpotlightItem) => void;
  onAction: (actionId: string, item: SpotlightItem) => void;
  onMarketItem?: (item: SpotlightItem) => void;
}

export function GlobalSpotlight(props: GlobalSpotlightProps) {
  const translate = (item: SpotlightItem) => {
    switch (item.kind) {
      case "page":
        props.onNavigate(item.path ?? item.symbol ?? "/screener");
        break;
      case "action":
        props.onAction(item.actionId ?? item.id.replace("action:", ""), item);
        break;
      case "stock":
      case "etf":
        props.onOpenSymbol(item);
        break;
      case "sector":
      case "theme":
      case "index":
        if (props.onMarketItem) {
          props.onMarketItem(item);
        } else {
          props.onNavigate("/screener/market");
        }
        break;
      default:
        break;
    }
  };

  return (
    <SpotlightPalette
      open={props.open}
      universe={props.universe}
      index={props.index}
      recents={props.recents}
      onClose={props.onClose}
      onApply={translate}
    />
  );
}
