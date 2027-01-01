// DEVELOPMENT ONLY. Synthetic dashboards seeded into the isolated dev organization, so the phone has several different dashboards to list,
// open and select. They bind to the same SYNTHETIC per-organization sources as everything else (src/data.mjs): no real data, no provider.
// The store assigns each an id and revision 1 when it is created. Only dev-mobile-server.mjs imports this file.
export const DEV_DASHBOARDS = [
 {
  "nds": 2,
  "title": "Monthly sales (backend)",
  "description": "Synthetic data only",
  "controls": [
   {
    "id": "period",
    "type": "dateRange",
    "label": "Period",
    "default": "90d"
   },
   {
    "id": "region",
    "type": "select",
    "label": "Region",
    "options": [
     "North",
     "South",
     "East"
    ]
   }
  ],
  "data": {
   "total": {
    "source": "sales",
    "dataset": "data",
    "select": [
     "revenue",
     "region",
     "date"
    ],
    "aggregates": [
     {
      "field": "revenue",
      "fn": "sum",
      "as": "revenue_sum"
     }
    ],
    "range": {
     "field": "date",
     "control": "period"
    },
    "filter": [
     {
      "field": "region",
      "op": "eq",
      "control": "region"
     }
    ]
   },
   "byRegion": {
    "source": "sales",
    "dataset": "data",
    "select": [
     "region",
     "orders",
     "date"
    ],
    "groupBy": [
     "region"
    ],
    "aggregates": [
     {
      "field": "orders",
      "fn": "sum",
      "as": "orders_sum"
     }
    ],
    "range": {
     "field": "date",
     "control": "period"
    }
   },
   "recent": {
    "source": "sales",
    "dataset": "data",
    "select": [
     "date",
     "region",
     "product",
     "orders"
    ],
    "sort": [
     {
      "field": "date",
      "dir": "desc"
     }
    ],
    "limit": 12,
    "filter": [
     {
      "field": "region",
      "op": "eq",
      "control": "region"
     }
    ]
   },
   "tickets": {
    "source": "support",
    "dataset": "data",
    "select": [
     "opened",
     "subject",
     "priority"
    ],
    "sort": [
     {
      "field": "opened",
      "dir": "desc"
     }
    ],
    "limit": 6
   },
   "health": {
    "source": "operations",
    "dataset": "data",
    "select": [
     "service",
     "state"
    ]
   },
   "goal": {
    "source": "operations",
    "dataset": "data",
    "select": [
     "completed"
    ],
    "aggregates": [
     {
      "field": "completed",
      "fn": "avg",
      "as": "completed_avg"
     }
    ]
   }
  },
  "widgets": [
   {
    "id": "period",
    "type": "dateRange",
    "control": "period"
   },
   {
    "id": "region",
    "type": "filter",
    "control": "region"
   },
   {
    "id": "revenue",
    "type": "metric",
    "title": "Revenue",
    "data": "total",
    "value": {
     "field": "revenue_sum"
    },
    "format": "integer"
   },
   {
    "id": "bars",
    "type": "chart",
    "title": "Orders by region",
    "data": "byRegion",
    "chart": "bar",
    "x": "region",
    "y": [
     "orders_sum"
    ]
   },
   {
    "id": "share",
    "type": "chart",
    "title": "Share",
    "data": "byRegion",
    "chart": "pie",
    "x": "region",
    "y": [
     "orders_sum"
    ]
   },
   {
    "id": "latest",
    "type": "table",
    "title": "Latest orders",
    "data": "recent",
    "columns": [
     "date",
     "region",
     "product",
     "orders"
    ]
   },
   {
    "id": "items",
    "type": "list",
    "title": "Newest tickets",
    "data": "tickets",
    "primary": "subject",
    "secondary": "priority"
   },
   {
    "id": "services",
    "type": "status",
    "title": "Services",
    "data": "health",
    "field": "state",
    "okValues": [
     "ok"
    ]
   },
   {
    "id": "goal",
    "type": "progress",
    "title": "Monthly target",
    "data": "goal",
    "value": {
     "field": "completed_avg"
    },
    "max": 100
   },
   {
    "id": "history",
    "type": "timeline",
    "title": "Ticket timeline",
    "data": "tickets",
    "time": "opened",
    "label": "subject"
   },
   {
    "id": "note",
    "type": "text",
    "markdown": "**Note:** all figures are [synthetic](https://example.com)."
   }
  ],
  "layout": {
   "wide": [
    [
     "period",
     "region"
    ],
    [
     "revenue",
     "goal",
     "services"
    ],
    [
     "bars",
     "share"
    ],
    [
     "latest",
     "items"
    ],
    [
     "history",
     "note"
    ]
   ],
   "compact": [
    [
     "period"
    ],
    [
     "region"
    ],
    [
     "revenue"
    ],
    [
     "goal"
    ],
    [
     "services"
    ],
    [
     "bars"
    ],
    [
     "share"
    ],
    [
     "latest"
    ],
    [
     "items"
    ],
    [
     "history"
    ],
    [
     "note"
    ]
   ]
  }
 },
 {
  "nds": 2,
  "title": "Sales trends (backend)",
  "description": "Synthetic data only",
  "controls": [
   {
    "id": "region",
    "type": "select",
    "label": "Region",
    "options": [
     "North",
     "South",
     "East"
    ]
   }
  ],
  "data": {
   "daily": {
    "source": "sales",
    "dataset": "data",
    "select": [
     "date",
     "revenue",
     "orders",
     "region"
    ],
    "groupBy": [
     "date"
    ],
    "aggregates": [
     {
      "field": "revenue",
      "fn": "sum",
      "as": "revenue_sum"
     },
     {
      "field": "orders",
      "fn": "sum",
      "as": "orders_sum"
     }
    ],
    "sort": [
     {
      "field": "date",
      "dir": "asc"
     }
    ],
    "range": {
     "field": "date",
     "preset": "30d"
    },
    "filter": [
     {
      "field": "region",
      "op": "eq",
      "control": "region"
     }
    ]
   }
  },
  "widgets": [
   {
    "id": "region",
    "type": "filter",
    "control": "region"
   },
   {
    "id": "revenue_line",
    "type": "chart",
    "title": "Revenue, last 30 days",
    "data": "daily",
    "chart": "line",
    "x": "date",
    "y": [
     "revenue_sum"
    ]
   },
   {
    "id": "orders_area",
    "type": "chart",
    "title": "Orders, last 30 days",
    "data": "daily",
    "chart": "area",
    "x": "date",
    "y": [
     "orders_sum"
    ]
   }
  ],
  "layout": {
   "wide": [
    [
     "region"
    ],
    [
     "revenue_line",
     "orders_area"
    ]
   ],
   "compact": [
    [
     "region"
    ],
    [
     "revenue_line"
    ],
    [
     "orders_area"
    ]
   ]
  }
 },
 {
  "nds": 2,
  "title": "Service health (backend)",
  "description": "Synthetic data only",
  "data": {
   "services": {
    "source": "operations",
    "dataset": "data",
    "select": [
     "service",
     "state",
     "checkedAt",
     "uptime"
    ],
    "sort": [
     {
      "field": "checkedAt",
      "dir": "desc"
     }
    ]
   },
   "uptime": {
    "source": "operations",
    "dataset": "data",
    "select": [
     "uptime"
    ],
    "aggregates": [
     {
      "field": "uptime",
      "fn": "avg",
      "as": "uptime_avg"
     }
    ]
   }
  },
  "widgets": [
   {
    "id": "uptime",
    "type": "metric",
    "title": "Average uptime %",
    "data": "uptime",
    "value": {
     "field": "uptime_avg"
    },
    "format": "number"
   },
   {
    "id": "now",
    "type": "status",
    "title": "Services now",
    "data": "services",
    "field": "state",
    "okValues": [
     "ok"
    ]
   },
   {
    "id": "events",
    "type": "eventFeed",
    "title": "Recent checks",
    "data": "services",
    "time": "checkedAt",
    "message": "service",
    "severity": "state"
   },
   {
    "id": "restart",
    "type": "action",
    "title": "Maintenance",
    "label": "Restart a service",
    "action": {
     "source": "operations",
     "id": "restart"
    }
   }
  ],
  "layout": {
   "wide": [
    [
     "uptime",
     "now"
    ],
    [
     "events",
     "restart"
    ]
   ],
   "compact": [
    [
     "uptime"
    ],
    [
     "now"
    ],
    [
     "events"
    ],
    [
     "restart"
    ]
   ]
  }
 }
];
