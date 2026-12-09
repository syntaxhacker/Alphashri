import { CorrelationHeatmap } from "../common/CorrelationHeatmap";

interface CorrelationMatrixProps {
  matrix: (number | null)[][];
  symbols: string[];
  isLoading?: boolean;
}

export function CorrelationMatrix(props: CorrelationMatrixProps) {
  return (
    <CorrelationHeatmap
      matrix={props.matrix}
      symbols={props.symbols}
      isLoading={props.isLoading}
      testId="correlation-matrix"
      valueFormatter={(v: number | null) => (v == null ? "N/A" : v.toFixed(2))}
    />
  );
}
