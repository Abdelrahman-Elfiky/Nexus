// Synthetic definitions used by the tests and the offline preview.
export const demoDashboard = () => ({
  nds: 2, id: "x", revision: 1, title: "Monthly sales", description: "Synthetic data only",
  controls: [{ id: "period", type: "dateRange", label: "Period", default: "90d" }, { id: "region", type: "select", label: "Region", options: ["North", "South", "East"] }],
  data: {
    total: { source: "sales", dataset: "data", select: ["revenue", "region", "date"], aggregates: [{ field: "revenue", fn: "sum", as: "revenue_sum" }], range: { field: "date", control: "period" }, filter: [{ field: "region", op: "eq", control: "region" }] },
    byRegion: { source: "sales", dataset: "data", select: ["region", "orders", "date"], groupBy: ["region"], aggregates: [{ field: "orders", fn: "sum", as: "orders_sum" }], range: { field: "date", control: "period" } },
    recent: { source: "sales", dataset: "data", select: ["date", "region", "product", "orders"], sort: [{ field: "date", dir: "desc" }], limit: 12, filter: [{ field: "region", op: "eq", control: "region" }] },
    tickets: { source: "support", dataset: "data", select: ["opened", "subject", "priority"], sort: [{ field: "opened", dir: "desc" }], limit: 6 },
    health: { source: "operations", dataset: "data", select: ["service", "state"] },
    goal: { source: "operations", dataset: "data", select: ["completed"], aggregates: [{ field: "completed", fn: "avg", as: "completed_avg" }] },
  },
  widgets: [
    { id: "period", type: "dateRange", control: "period" }, { id: "region", type: "filter", control: "region" },
    { id: "revenue", type: "metric", title: "Revenue", data: "total", value: { field: "revenue_sum" }, format: "integer" },
    { id: "bars", type: "chart", title: "Orders by region", data: "byRegion", chart: "bar", x: "region", y: ["orders_sum"] },
    { id: "share", type: "chart", title: "Share", data: "byRegion", chart: "pie", x: "region", y: ["orders_sum"] },
    { id: "latest", type: "table", title: "Latest orders", data: "recent", columns: ["date", "region", "product", "orders"] },
    { id: "items", type: "list", title: "Newest tickets", data: "tickets", primary: "subject", secondary: "priority" },
    { id: "services", type: "status", title: "Services", data: "health", field: "state", okValues: ["ok"] },
    { id: "goal", type: "progress", title: "Monthly target", data: "goal", value: { field: "completed_avg" }, max: 100 },
    { id: "history", type: "timeline", title: "Ticket timeline", data: "tickets", time: "opened", label: "subject" },
    { id: "note", type: "text", markdown: "**Note:** all figures are [synthetic](https://example.com)." },
  ],
  layout: { wide: [["period", "region"], ["revenue", "goal", "services"], ["bars", "share"], ["latest", "items"], ["history", "note"]], compact: [["period"], ["region"], ["revenue"], ["goal"], ["services"], ["bars"], ["share"], ["latest"], ["items"], ["history"], ["note"]] },
});
