# Task Register

Updated 2026-12-21. Statuses: NOT STARTED, IN PROGRESS, COMPLETE, PARTIALLY COMPLETE, BLOCKED, FAILED, NEEDS REVIEW.
The title is the task's name; the ID is a secondary reference. Full detail is in MASTER-ROADMAP.md.
"NOT STARTED" refers to the task as defined; some have earlier work in the code that the task will audit.

## New entry template
| Task title | Status | Depends on | Size | Date | Evidence | Ref |

## Milestone 0: Security remediation and backend safety

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Save the Complete Project Roadmap and Security Findings | COMPLETE | None | Small | 2026-12-21 | CHANGELOG.md | NXM-001 |
| Initialize Git and Establish a Safe Project Baseline | IN PROGRESS | “Save the Complete Project Roadmap and Security Findings” (NXM-001) | Small |  2026-12-21 | Mobile baseline only (D:\nexus-mobile); CURRENT-TASK.md | NXM-002 |
| Establish a Safe Backend Project Baseline | NOT STARTED | “Save the Complete Project Roadmap and Security Findings” (NXM-001) | Small |  | Split from the NXM-002 roadmap task; not approved. Gate G0 for nexus-poc code stays closed until done | NXM-002b |
| Select and Document the Backend Architecture | NOT STARTED | “Save the Complete Project Roadmap and Security Findings” (NXM-001) | Medium |  |  | NXM-003 |
| Record the Backend Security Test Baseline | NOT STARTED | “Initialize Git and Establish a Safe Project Baseline” (NXM-002) | Small |  |  | NXM-004 |
| Correct the MCP Consent Disclosure | NOT STARTED | “Record the Backend Security Test Baseline” (NXM-004) | Medium |  |  | NXM-005 |
| Strengthen Secret Detection Before Sharing | NOT STARTED | “Record the Backend Security Test Baseline” (NXM-004) | Medium |  |  | NXM-006 |
| Quarantine Blocked Messages Before They Enter History | NOT STARTED | “Strengthen Secret Detection Before Sharing” (NXM-006) | Small |  |  | NXM-007 |
| Stop Resending Stopped Messages and Storing Held Secrets | NOT STARTED | “Quarantine Blocked Messages Before They Enter History” (NXM-007) | Medium |  |  | NXM-008 |
| Block Cancelled or Revoked Navigation Commands | NOT STARTED | “Record the Backend Security Test Baseline” (NXM-004) | Medium |  |  | NXM-009 |
| Revalidate Organization Membership During AI Turns | NOT STARTED | “Record the Backend Security Test Baseline” (NXM-004) | Medium |  |  | NXM-010 |
| Bind Consent to the Provider That Actually Sends | NOT STARTED | “Record the Backend Security Test Baseline” (NXM-004) | Medium |  |  | NXM-011 |
| Make Egress Switch Changes Safe Under Concurrency | NOT STARTED | “Record the Backend Security Test Baseline” (NXM-004) | Medium |  |  | NXM-012 |
| Reject Unknown or Reserved IDs in Egress Switches | NOT STARTED | “Make Egress Switch Changes Safe Under Concurrency” (NXM-012) | Small |  |  | NXM-013 |
| Keep Expired Switches Off After Clock Changes | NOT STARTED | “Make Egress Switch Changes Safe Under Concurrency” (NXM-012) | Small |  |  | NXM-014 |
| Prevent Lost Revocations in the Data Store | NOT STARTED | “Make Egress Switch Changes Safe Under Concurrency” (NXM-012) | Medium |  |  | NXM-015 |
| Make Store Permission Defaults Fail Closed | NOT STARTED | “Prevent Lost Revocations in the Data Store” (NXM-015) | Small |  |  | NXM-016 |
| Keep the Consent Panel in Step With the Server | NOT STARTED | “Correct the MCP Consent Disclosure” (NXM-005) | Medium |  |  | NXM-017 |
| Show Every Failed Revoke to the User | NOT STARTED | “Keep the Consent Panel in Step With the Server” (NXM-017) | Small |  |  | NXM-018 |
| Record Token Spend for Stopped Replies | NOT STARTED | “Record the Backend Security Test Baseline” (NXM-004) | Small |  |  | NXM-019 |
| Record Operator Identity on Switch Changes | NOT STARTED | “Reject Unknown or Reserved IDs in Egress Switches” (NXM-013) | Medium |  |  | NXM-020 |
| Audit Tool Calls and Make Audit Records Durable | NOT STARTED | “Record Operator Identity on Switch Changes” (NXM-020) | Medium |  |  | NXM-021 |
| Require Fresh Sign-In for Grants and Design MCP Write Approval | NOT STARTED | “Revalidate Organization Membership During AI Turns” (NXM-010) | Medium |  |  | NXM-022 |
| Test Consent and Approval Screens in a Real Browser | NOT STARTED | “Correct the MCP Consent Disclosure” (NXM-005),“Keep the Consent Panel in Step With the Server” (NXM-017),“Show Every Failed Revoke to the User” (NXM-018) | Medium |  |  | NXM-023 |
| Record AI Provider Retention and Training Terms | NOT STARTED | “Save the Complete Project Roadmap and Security Findings” (NXM-001) | Small |  |  | NXM-024 |
| Obtain an Independent Review of the Security Fixes | NOT STARTED | every task from “Correct the MCP Consent Disclosure” (NXM-005) through “Record AI Provider Retention and Training Terms” (NXM-024) | Large |  |  | NXM-025 |

## Milestone 1: Flutter project foundation

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Audit the Existing Flutter Application | NOT STARTED | “Initialize Git and Establish a Safe Project Baseline” (NXM-002) | Medium |  |  | NXM-030 |
| Make the Android Debug Build Work and Launch | NOT STARTED | “Audit the Existing Flutter Application” (NXM-030) | Small |  |  | NXM-031 |
| Set the Android Application Identity and Build Flavours | NOT STARTED | “Make the Android Debug Build Work and Launch” (NXM-031) | Small |  |  | NXM-032 |
| Choose the Mobile Architecture and Dependencies | NOT STARTED | “Select and Document the Backend Architecture” (NXM-003),“Audit the Existing Flutter Application” (NXM-030) | Medium |  |  | NXM-033 |
| Complete the Design System and Theming | NOT STARTED | “Audit the Existing Flutter Application” (NXM-030) | Medium |  |  | NXM-034 |
| Build the App Navigation and Route Model | NOT STARTED | “Choose the Mobile Architecture and Dependencies” (NXM-033) | Medium |  |  | NXM-035 |
| Define Error Handling and Safe Logging | NOT STARTED | “Choose the Mobile Architecture and Dependencies” (NXM-033) | Small |  |  | NXM-036 |
| Set Up Development and Production Configuration | NOT STARTED | “Choose the Mobile Architecture and Dependencies” (NXM-033) | Small |  |  | NXM-037 |
| Create the Flutter Test Harness and Check Script | NOT STARTED | “Audit the Existing Flutter Application” (NXM-030) | Small |  |  | NXM-038 |

## Milestone 2: NDS dashboard contract

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Document the NDS 2 Contract and Its Limits | NOT STARTED | “Save the Complete Project Roadmap and Security Findings” (NXM-001) | Small |  |  | NXM-050 |
| Audit the Typed Dart Dashboard Models | NOT STARTED | “Document the NDS 2 Contract and Its Limits” (NXM-050) | Medium |  |  | NXM-051 |
| Verify Dashboard Validation Against the Original Contract | NOT STARTED | “Document the NDS 2 Contract and Its Limits” (NXM-050) | Small |  |  | NXM-052 |
| Isolate Failing and Unknown Dashboard Widgets | NOT STARTED | “Audit the Typed Dart Dashboard Models” (NXM-051) | Small |  |  | NXM-053 |
| Handle Phone, Tablet and Wide Dashboard Layouts | NOT STARTED | “Audit the Typed Dart Dashboard Models” (NXM-051) | Small |  |  | NXM-054 |
| Document the Dashboard Rendering Architecture | NOT STARTED | “Isolate Failing and Unknown Dashboard Widgets” (NXM-053),“Handle Phone, Tablet and Wide Dashboard Layouts” (NXM-054) | Small |  |  | NXM-055 |
| Test That Web and Mobile Show the Same Dashboard Values | NOT STARTED | “Verify Dashboard Validation Against the Original Contract” (NXM-052),“Record the Backend Security Test Baseline” (NXM-004) | Medium |  |  | NXM-056 |
| Design the NDS 3 Contract Extension | NOT STARTED | “Document the NDS 2 Contract and Its Limits” (NXM-050) | Large |  |  | NXM-057 |

## Milestone 3: Dashboard rendering engine

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Harden the KPI Metric Widgets | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-070 |
| Harden the Line, Bar, Area and Pie Charts | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Large |  |  | NXM-071 |
| Harden the Data Table Widget | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Medium |  |  | NXM-072 |
| Harden the List Widget | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-073 |
| Harden the Status Widget | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-074 |
| Harden the Progress Widget | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-075 |
| Harden the Timeline Widget | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-076 |
| Harden the Event Feed Widget | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-077 |
| Harden Safe Text Rendering | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-078 |
| Implement Interactive Dashboard Filtering | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Medium |  |  | NXM-079 |
| Implement Dashboard Date Range Controls | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-080 |
| Present Dashboard Actions Safely Without Execution | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-081 |
| Make Dashboards Responsive on All Screen Sizes | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Medium |  |  | NXM-082 |
| Design Dashboard Loading and Empty States | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Small |  |  | NXM-083 |
| Show Dashboard Errors and Stale Data Honestly | NOT STARTED | “Document the Dashboard Rendering Architecture” (NXM-055) | Medium |  |  | NXM-084 |
| Test Dashboard Interactions on a Device | NOT STARTED | every task from “Harden the KPI Metric Widgets” (NXM-070) through “Show Dashboard Errors and Stale Data Honestly” (NXM-084),“Make the Android Debug Build Work and Launch” (NXM-031) | Medium |  |  | NXM-085 |

## Milestone 4: Mobile backend API

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Specify the Mobile API Contract and Versioning | NOT STARTED | “Select and Document the Backend Architecture” (NXM-003),“Obtain an Independent Review of the Security Fixes” (NXM-025) | Medium |  |  | NXM-100 |
| Implement Secure Mobile Authentication | NOT STARTED | “Specify the Mobile API Contract and Versioning” (NXM-100),“Choose the Mobile Architecture and Dependencies” (NXM-033) | Large |  |  | NXM-101 |
| Design Secure HTTPS Access to the Backend | NOT STARTED | “Specify the Mobile API Contract and Versioning” (NXM-100) | Medium |  |  | NXM-102 |
| Move Backend Storage to a Persistent Database | NOT STARTED | “Select and Document the Backend Architecture” (NXM-003),“Prevent Lost Revocations in the Data Store” (NXM-015) | Large |  |  | NXM-103 |
| Connect the Mobile App to the Backend API | NOT STARTED | “Implement Secure Mobile Authentication” (NXM-101),“Design Secure HTTPS Access to the Backend” (NXM-102),“Serve the Dashboard Library to Mobile” (NXM-106) | Medium |  |  | NXM-104 |
| Add User Profile and Organization Context | NOT STARTED | “Implement Secure Mobile Authentication” (NXM-101) | Medium |  |  | NXM-105 |
| Serve the Dashboard Library to Mobile | NOT STARTED | “Specify the Mobile API Contract and Versioning” (NXM-100),“Implement Secure Mobile Authentication” (NXM-101) | Small |  |  | NXM-106 |
| Serve Dashboard Metadata | NOT STARTED | “Serve the Dashboard Library to Mobile” (NXM-106) | Small |  |  | NXM-107 |
| Serve Dashboard Definitions for Mobile Display | NOT STARTED | “Serve the Dashboard Library to Mobile” (NXM-106),“Verify Dashboard Validation Against the Original Contract” (NXM-052) | Medium |  |  | NXM-108 |
| Serve Dashboard Data With Timestamps | NOT STARTED | “Serve Dashboard Definitions for Mobile Display” (NXM-108) | Small |  |  | NXM-109 |
| Validate Server-Side Dashboard Filters | NOT STARTED | “Serve Dashboard Data With Timestamps” (NXM-109) | Small |  |  | NXM-110 |
| Add Pagination for Large Results | NOT STARTED | “Serve Dashboard Data With Timestamps” (NXM-109),“Design the NDS 3 Contract Extension” (NXM-057) | Medium |  |  | NXM-111 |
| Add Server-Side Sorting and Searching | NOT STARTED | “Add Pagination for Large Results” (NXM-111) | Medium |  |  | NXM-112 |
| Add Comparison Period Calculations | NOT STARTED | “Serve Dashboard Data With Timestamps” (NXM-109),“Design the NDS 3 Contract Extension” (NXM-057) | Medium |  |  | NXM-113 |
| Implement Dashboard Drill-Down | NOT STARTED | “Add Server-Side Sorting and Searching” (NXM-112),“Design the NDS 3 Contract Extension” (NXM-057) | Large |  |  | NXM-114 |
| Add Data Refresh Requests | NOT STARTED | “Serve Dashboard Data With Timestamps” (NXM-109) | Medium |  |  | NXM-115 |
| Report the Status of Long-Running Operations | NOT STARTED | “Add Data Refresh Requests” (NXM-115) | Small |  |  | NXM-116 |
| Serve the Activity and Events Feed | NOT STARTED | “Store Events Securely” (NXM-221),“Specify the Mobile API Contract and Versioning” (NXM-100) | Medium |  |  | NXM-117 |
| Build the Integration Management API | NOT STARTED | “Declare Connector Capabilities” (NXM-201),“Protect Stored Source Credentials” (NXM-203) | Medium |  |  | NXM-118 |
| Review Mobile API Security Before Exposure | NOT STARTED | “Implement Secure Mobile Authentication” (NXM-101),“Design Secure HTTPS Access to the Backend” (NXM-102),every task from “Add User Profile and Organization Context” (NXM-105) through “Validate Server-Side Dashboard Filters” (NXM-110) | Medium |  |  | NXM-129 |

## Milestone 5: Dashboard library and management

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Build the Dashboard Library | NOT STARTED | “Connect the Mobile App to the Backend API” (NXM-104),“Serve the Dashboard Library to Mobile” (NXM-106) | Medium |  |  | NXM-130 |
| Add Dashboard Search | NOT STARTED | “Build the Dashboard Library” (NXM-130) | Small |  |  | NXM-131 |
| Persist Favorite Dashboards | NOT STARTED | “Build the Dashboard Library” (NXM-130) | Small |  |  | NXM-132 |
| Pin Dashboards to the Home Screen | NOT STARTED | “Persist Favorite Dashboards” (NXM-132) | Small |  |  | NXM-133 |
| Organize Dashboards Into Collections | NOT STARTED | “Persist Favorite Dashboards” (NXM-132) | Medium |  |  | NXM-134 |
| Browse Server Workspaces | NOT STARTED | “Serve Dashboard Definitions for Mobile Display” (NXM-108) | Medium |  |  | NXM-135 |
| Rename Dashboards Safely | NOT STARTED | “Build the Dashboard Library” (NXM-130),“Move Backend Storage to a Persistent Database” (NXM-103) | Small |  |  | NXM-136 |
| Add Manual Dashboard Refresh | NOT STARTED | “Add Data Refresh Requests” (NXM-115),“Report the Status of Long-Running Operations” (NXM-116) | Small |  |  | NXM-137 |
| Show Connection Status and Last Update Time | NOT STARTED | “Serve Dashboard Metadata” (NXM-107),“Report Source Errors and Health” (NXM-208) | Small |  |  | NXM-138 |
| Implement Safe Dashboard Removal and Restore | NOT STARTED | “Rename Dashboards Safely” (NXM-136) | Medium |  |  | NXM-139 |
| Add Dashboard Revision History | NOT STARTED | “Move Backend Storage to a Persistent Database” (NXM-103),“Rename Dashboards Safely” (NXM-136) | Medium |  |  | NXM-140 |

## Milestone 6: MCP integration

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Map the Existing MCP Architecture | NOT STARTED | “Save the Complete Project Roadmap and Security Findings” (NXM-001) | Small |  |  | NXM-150 |
| Define MCP Client and Server Responsibilities | NOT STARTED | “Map the Existing MCP Architecture” (NXM-150),“Select and Document the Backend Architecture” (NXM-003) | Small |  |  | NXM-151 |
| Define MCP Authentication and Authorization Boundaries | NOT STARTED | “Define MCP Client and Server Responsibilities” (NXM-151) | Small |  |  | NXM-152 |
| Create the Supported MCP Tool Registry | NOT STARTED | “Define MCP Authentication and Authorization Boundaries” (NXM-152) | Small |  |  | NXM-153 |
| Test MCP Identity and Tenant Isolation | NOT STARTED | “Create the Supported MCP Tool Registry” (NXM-153) | Medium |  |  | NXM-154 |
| Test MCP Dashboard Discovery | NOT STARTED | “Test MCP Identity and Tenant Isolation” (NXM-154) | Small |  |  | NXM-155 |
| Test MCP Dashboard Listing | NOT STARTED | “Test MCP Dashboard Discovery” (NXM-155) | Small |  |  | NXM-156 |
| Test MCP Dashboard Retrieval | NOT STARTED | “Test MCP Dashboard Listing” (NXM-156) | Small |  |  | NXM-157 |
| Test Dashboard Creation With Synthetic Data | NOT STARTED | “Test MCP Dashboard Retrieval” (NXM-157) | Medium |  |  | NXM-158 |
| Test Dashboard Updates With Synthetic Data | NOT STARTED | “Test Dashboard Creation With Synthetic Data” (NXM-158) | Medium |  |  | NXM-159 |
| Test Denial of Unsupported MCP Tools | NOT STARTED | “Create the Supported MCP Tool Registry” (NXM-153) | Small |  |  | NXM-160 |
| Test Malformed MCP Requests | NOT STARTED | “Test Denial of Unsupported MCP Tools” (NXM-160) | Small |  |  | NXM-161 |
| Test MCP Permission Failures | NOT STARTED | “Test MCP Identity and Tenant Isolation” (NXM-154),“Make Store Permission Defaults Fail Closed” (NXM-016) | Small |  |  | NXM-162 |
| Test MCP Consent Requirements | NOT STARTED | “Correct the MCP Consent Disclosure” (NXM-005),“Bind Consent to the Provider That Actually Sends” (NXM-011),“Make Egress Switch Changes Safe Under Concurrency” (NXM-012) | Medium |  |  | NXM-163 |
| Test Revocation During an MCP Operation | NOT STARTED | “Block Cancelled or Revoked Navigation Commands” (NXM-009),“Revalidate Organization Membership During AI Turns” (NXM-010),“Test MCP Consent Requirements” (NXM-163) | Medium |  |  | NXM-164 |
| Test MCP Disconnect and Reconnect | NOT STARTED | “Test Revocation During an MCP Operation” (NXM-164),“Prevent Lost Revocations in the Data Store” (NXM-015) | Small |  |  | NXM-165 |
| Prevent Duplicate Actions on MCP Retries | NOT STARTED | “Test Dashboard Updates With Synthetic Data” (NXM-159),“Block Cancelled or Revoked Navigation Commands” (NXM-009) | Medium |  |  | NXM-166 |
| Standardize Safe MCP Error Reporting | NOT STARTED | “Test Malformed MCP Requests” (NXM-161) | Small |  |  | NXM-167 |
| Verify MCP Audit Records | NOT STARTED | “Audit Tool Calls and Make Audit Records Durable” (NXM-021),“Test MCP Permission Failures” (NXM-162) | Small |  |  | NXM-168 |
| Connect the Mobile Assistant to Backend Tools | NOT STARTED | “Define MCP Client and Server Responsibilities” (NXM-151),“Store Conversation State on the Server” (NXM-181),“Build a Deterministic Fake AI Provider” (NXM-183) | Medium |  |  | NXM-169 |
| Obtain an Independent MCP Security Review | NOT STARTED | every task from “Map the Existing MCP Architecture” (NXM-150) through “Connect the Mobile Assistant to Backend Tools” (NXM-169),“Obtain an Independent Review of the Security Fixes” (NXM-025) | Medium |  |  | NXM-170 |

## Milestone 7: Claude assistant

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Build the Assistant Conversation Screen | NOT STARTED | “Complete the Design System and Theming” (NXM-034) | Medium |  |  | NXM-180 |
| Store Conversation State on the Server | NOT STARTED | “Implement Secure Mobile Authentication” (NXM-101),“Build the Assistant Conversation Screen” (NXM-180),“Stop Resending Stopped Messages and Storing Held Secrets” (NXM-008) | Medium |  |  | NXM-181 |
| Attach Dashboard Context to Assistant Requests | NOT STARTED | “Store Conversation State on the Server” (NXM-181),“Test MCP Dashboard Retrieval” (NXM-157) | Medium |  |  | NXM-182 |
| Build a Deterministic Fake AI Provider | NOT STARTED | “Record the Backend Security Test Baseline” (NXM-004) | Medium |  |  | NXM-183 |
| Route Natural-Language Requests to Allowed Tools | NOT STARTED | “Build a Deterministic Fake AI Provider” (NXM-183),“Create the Supported MCP Tool Registry” (NXM-153) | Medium |  |  | NXM-184 |
| Enforce Permissions on Every Assistant Tool Call | NOT STARTED | “Route Natural-Language Requests to Allowed Tools” (NXM-184),“Revalidate Organization Membership During AI Turns” (NXM-010) | Small |  |  | NXM-185 |
| Manage AI Sharing Consent on Mobile | NOT STARTED | “Correct the MCP Consent Disclosure” (NXM-005),“Require Fresh Sign-In for Grants and Design MCP Write Approval” (NXM-022),“Store Conversation State on the Server” (NXM-181) | Medium |  |  | NXM-186 |
| Recover From Assistant Failures | NOT STARTED | “Store Conversation State on the Server” (NXM-181) | Small |  |  | NXM-187 |
| Save Assistant Changes as Drafts | NOT STARTED | “Move Backend Storage to a Persistent Database” (NXM-103),“Serve Dashboard Definitions for Mobile Display” (NXM-108),“Verify Dashboard Validation Against the Original Contract” (NXM-052) | Medium |  |  | NXM-188 |
| Preview Dashboard Changes Before Approval | NOT STARTED | “Save Assistant Changes as Drafts” (NXM-188) | Medium |  |  | NXM-189 |
| Require Human Confirmation to Apply Changes | NOT STARTED | “Preview Dashboard Changes Before Approval” (NXM-189),“Enforce Permissions on Every Assistant Tool Call” (NXM-185),“Require Fresh Sign-In for Grants and Design MCP Write Approval” (NXM-022) | Medium |  |  | NXM-190 |
| Render Assistant Results Safely | NOT STARTED | “Build the Assistant Conversation Screen” (NXM-180),“Document the Dashboard Rendering Architecture” (NXM-055) | Medium |  |  | NXM-191 |
| Activate a Real AI Provider Under Control | NOT STARTED | “Obtain an Independent Review of the Security Fixes” (NXM-025),“Obtain an Independent MCP Security Review” (NXM-170),“Manage AI Sharing Consent on Mobile” (NXM-186),“Require Human Confirmation to Apply Changes” (NXM-190),“Record AI Provider Retention and Training Terms” (NXM-024) | Medium |  |  | NXM-192 |

## Milestone 8: Cloud and data integrations

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Define the Data Connector Interface | NOT STARTED | “Select and Document the Backend Architecture” (NXM-003) | Medium |  |  | NXM-200 |
| Declare Connector Capabilities | NOT STARTED | “Define the Data Connector Interface” (NXM-200) | Small |  |  | NXM-201 |
| Design Server-Side Source Authentication | NOT STARTED | “Define the Data Connector Interface” (NXM-200),“Implement Secure Mobile Authentication” (NXM-101) | Medium |  |  | NXM-202 |
| Protect Stored Source Credentials | NOT STARTED | “Design Server-Side Source Authentication” (NXM-202),“Move Backend Storage to a Persistent Database” (NXM-103) | Large |  |  | NXM-203 |
| Protect Outbound Connections Against SSRF | NOT STARTED | “Define the Data Connector Interface” (NXM-200) | Medium |  |  | NXM-204 |
| Test Source Connections Safely | NOT STARTED | “Protect Stored Source Credentials” (NXM-203),“Protect Outbound Connections Against SSRF” (NXM-204) | Small |  |  | NXM-205 |
| Query Data Through Connectors | NOT STARTED | “Define the Data Connector Interface” (NXM-200),“Serve Dashboard Data With Timestamps” (NXM-109) | Large |  |  | NXM-206 |
| Schedule and Cache Data Refresh | NOT STARTED | “Query Data Through Connectors” (NXM-206),“Add Data Refresh Requests” (NXM-115) | Medium |  |  | NXM-207 |
| Report Source Errors and Health | NOT STARTED | “Query Data Through Connectors” (NXM-206) | Small |  |  | NXM-208 |
| Test Tenant Isolation Across Connectors | NOT STARTED | “Define the Data Connector Interface” (NXM-200),“Protect Stored Source Credentials” (NXM-203) | Medium |  |  | NXM-209 |
| Build the First Real Data Connector | NOT STARTED | every task from “Protect Stored Source Credentials” (NXM-203) through “Test Tenant Isolation Across Connectors” (NXM-209) | Large |  |  | NXM-210 |
| Add Further Data Connectors One at a Time | NOT STARTED | “Build the First Real Data Connector” (NXM-210) | Large |  |  | NXM-211 |

## Milestone 9: Events, monitoring and notifications

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Define the Backend Event Model | NOT STARTED | “Specify the Mobile API Contract and Versioning” (NXM-100) | Small |  |  | NXM-220 |
| Store Events Securely | NOT STARTED | “Define the Backend Event Model” (NXM-220),“Move Backend Storage to a Persistent Database” (NXM-103) | Medium |  |  | NXM-221 |
| Generate Events From System Operations | NOT STARTED | “Store Events Securely” (NXM-221) | Medium |  |  | NXM-222 |
| Alert on Refresh Failures and Recovery | NOT STARTED | “Generate Events From System Operations” (NXM-222),“Schedule and Cache Data Refresh” (NXM-207) | Small |  |  | NXM-223 |
| Alert on Important Metric Changes | NOT STARTED | “Generate Events From System Operations” (NXM-222),“Serve Dashboard Data With Timestamps” (NXM-109) | Medium |  |  | NXM-224 |
| Register Devices for Push Notifications | NOT STARTED | “Implement Secure Mobile Authentication” (NXM-101),“Move Backend Storage to a Persistent Database” (NXM-103) | Medium |  |  | NXM-225 |
| Let Users Choose Notification Preferences | NOT STARTED | “Register Devices for Push Notifications” (NXM-225) | Small |  |  | NXM-226 |
| Deliver Android Push Notifications | NOT STARTED | “Register Devices for Push Notifications” (NXM-225),“Let Users Choose Notification Preferences” (NXM-226),“Generate Events From System Operations” (NXM-222),“Keep Notification Payloads Private” (NXM-230) | Medium |  |  | NXM-227 |
| Update Events While the App Is Open | NOT STARTED | “Serve the Activity and Events Feed” (NXM-117) | Small |  |  | NXM-228 |
| Prevent Lost or Duplicate Notifications | NOT STARTED | “Deliver Android Push Notifications” (NXM-227) | Medium |  |  | NXM-229 |
| Keep Notification Payloads Private | NOT STARTED | “Define the Backend Event Model” (NXM-220) | Small |  |  | NXM-230 |

## Milestone 10: Android widgets

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Design the Android Widget Architecture | NOT STARTED | “Implement Secure Mobile Authentication” (NXM-101),“Serve Dashboard Data With Timestamps” (NXM-109) | Small |  |  | NXM-240 |
| Create the Native Android Widget Shell | NOT STARTED | “Design the Android Widget Architecture” (NXM-240),“Set the Android Application Identity and Build Flavours” (NXM-032) | Medium |  |  | NXM-241 |
| Show Selected Metrics in the Android Widget | NOT STARTED | “Create the Native Android Widget Shell” (NXM-241),“Set the Widget Refresh Strategy” (NXM-243),“Secure Widget Authentication and Access” (NXM-244) | Medium |  |  | NXM-242 |
| Set the Widget Refresh Strategy | NOT STARTED | “Design the Android Widget Architecture” (NXM-240) | Small |  |  | NXM-243 |
| Secure Widget Authentication and Access | NOT STARTED | “Design the Android Widget Architecture” (NXM-240),“Review Mobile API Security Before Exposure” (NXM-129) | Medium |  |  | NXM-244 |
| Protect Widget Values on the Lock Screen | NOT STARTED | “Show Selected Metrics in the Android Widget” (NXM-242) | Small |  |  | NXM-245 |
| Clear Widget Data on Sign-Out | NOT STARTED | “Show Selected Metrics in the Android Widget” (NXM-242),“Add User Profile and Organization Context” (NXM-105) | Small |  |  | NXM-246 |
| Configure Which Metrics a Widget Shows | NOT STARTED | “Show Selected Metrics in the Android Widget” (NXM-242) | Medium |  |  | NXM-247 |
| Test Android Widgets Across Devices | NOT STARTED | every task from “Create the Native Android Widget Shell” (NXM-241) through “Configure Which Metrics a Widget Shows” (NXM-247) | Small |  |  | NXM-248 |

## Milestone 11: iOS

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Add the iOS Platform to the Flutter App | NOT STARTED | “Make the Android Debug Build Work and Launch” (NXM-031),“Set the Android Application Identity and Build Flavours” (NXM-032) | Medium |  |  | NXM-260 |
| Implement Secure iOS Sign-In | NOT STARTED | “Implement Secure Mobile Authentication” (NXM-101),“Add the iOS Platform to the Flutter App” (NXM-260) | Medium |  |  | NXM-261 |
| Set Up iOS Secure Storage | NOT STARTED | “Implement Secure iOS Sign-In” (NXM-261) | Small |  |  | NXM-262 |
| Handle the iOS App Lifecycle | NOT STARTED | “Add the iOS Platform to the Flutter App” (NXM-260) | Small |  |  | NXM-263 |
| Deliver iOS Push Notifications | NOT STARTED | “Deliver Android Push Notifications” (NXM-227),“Keep Notification Payloads Private” (NXM-230),“Add the iOS Platform to the Flutter App” (NXM-260) | Medium |  |  | NXM-264 |
| Build iOS Widgets With WidgetKit | NOT STARTED | “Design the Android Widget Architecture” (NXM-240),“Set Up iOS Secure Storage” (NXM-262) | Large |  |  | NXM-265 |
| Declare iOS Privacy Practices | NOT STARTED | “Deliver iOS Push Notifications” (NXM-264),“Build iOS Widgets With WidgetKit” (NXM-265) | Small |  |  | NXM-266 |
| Test the App on iOS Devices | NOT STARTED | every task from “Add the iOS Platform to the Flutter App” (NXM-260) through “Declare iOS Privacy Practices” (NXM-266) | Medium |  |  | NXM-267 |
| Prepare for App Store Review | NOT STARTED | “Test the App on iOS Devices” (NXM-267),“Implement Data Retention and Account Deletion” (NXM-290) | Medium |  |  | NXM-268 |

## Milestone 12: Quality and release

| Task title | Status | Depends on | Size | Date | Evidence | Ref |
|---|---|---|---|---|---|---|
| Close Unit Test Coverage Gaps | NOT STARTED | “Create the Flutter Test Harness and Check Script” (NXM-038) | Medium |  |  | NXM-280 |
| Test Every Screen State | NOT STARTED | “Test Dashboard Interactions on a Device” (NXM-085) | Medium |  |  | NXM-281 |
| Test the App Against a Local Backend | NOT STARTED | “Connect the Mobile App to the Backend API” (NXM-104) | Medium |  |  | NXM-282 |
| Test the Mobile API Contract on Both Sides | NOT STARTED | “Specify the Mobile API Contract and Versioning” (NXM-100),“Connect the Mobile App to the Backend API” (NXM-104) | Small |  |  | NXM-283 |
| Assemble the Repeatable Security Test Suite | NOT STARTED | “Obtain an Independent Review of the Security Fixes” (NXM-025),“Review Mobile API Security Before Exposure” (NXM-129),“Obtain an Independent MCP Security Review” (NXM-170) | Medium |  |  | NXM-284 |
| Meet Performance Budgets | NOT STARTED | “Test Dashboard Interactions on a Device” (NXM-085),“Serve Dashboard Data With Timestamps” (NXM-109) | Medium |  |  | NXM-285 |
| Meet Accessibility Requirements | NOT STARTED | “Make Dashboards Responsive on All Screen Sizes” (NXM-082) | Medium |  |  | NXM-286 |
| Define Offline Behaviour | NOT STARTED | “Show Dashboard Errors and Stale Data Honestly” (NXM-084),“Connect the Mobile App to the Backend API” (NXM-104) | Medium |  |  | NXM-287 |
| Recover From Crashes, Expiry and Outages | NOT STARTED | “Recover From Assistant Failures” (NXM-187),“Test the App Against a Local Backend” (NXM-282) | Medium |  |  | NXM-288 |
| Set Up Backend Deployment and Operations | NOT STARTED | “Design Secure HTTPS Access to the Backend” (NXM-102),“Move Backend Storage to a Persistent Database” (NXM-103),“Review Mobile API Security Before Exposure” (NXM-129) | Large |  |  | NXM-289 |
| Implement Data Retention and Account Deletion | NOT STARTED | “Move Backend Storage to a Persistent Database” (NXM-103) | Medium |  |  | NXM-290 |
| Set Up Continuous Integration | NOT STARTED | “Initialize Git and Establish a Safe Project Baseline” (NXM-002),“Create the Flutter Test Harness and Check Script” (NXM-038) | Small |  |  | NXM-291 |
| Build the Signed Android Release | NOT STARTED | “Make the Android Debug Build Work and Launch” (NXM-031),“Set the Android Application Identity and Build Flavours” (NXM-032),every task from “Test Every Screen State” (NXM-281) through “Recover From Crashes, Expiry and Outages” (NXM-288) | Medium |  |  | NXM-294 |
| Build the Signed iOS Release | NOT STARTED | “Test the App on iOS Devices” (NXM-267) | Medium |  |  | NXM-295 |
| Prepare Store Listings and Declarations | NOT STARTED | “Implement Data Retention and Account Deletion” (NXM-290),“Build the Signed Android Release” (NXM-294),“Build the Signed iOS Release” (NXM-295) | Medium |  |  | NXM-296 |
| Hold the Final Release Gate Review | NOT STARTED | every task from “Close Unit Test Coverage Gaps” (NXM-280) through “Set Up Continuous Integration” (NXM-291),every task from “Build the Signed Android Release” (NXM-294) through “Prepare Store Listings and Declarations” (NXM-296) | Small |  |  | NXM-297 |
