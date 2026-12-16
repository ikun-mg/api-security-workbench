# UML ER 图

![API 安全调用与自动化管控系统 ER 图](assets/uml/er.png)

[查看 SVG 源图](assets/uml/ER图.svg)

```mermaid
erDiagram
  USERS ||--o{ USER_SESSIONS : owns
  USERS ||--o{ MEMBERSHIPS : joins
  USERS ||--o{ MANUAL_DISPOSITIONS : decides
  PROJECTS ||--o{ MEMBERSHIPS : contains
  PROJECTS ||--o{ PROJECT_TOKENS : issues
  PROJECTS ||--o{ UPSTREAM_SERVICES : configures
  UPSTREAM_SERVICES ||--o{ UPSTREAM_CREDENTIALS : protects
  UPSTREAM_SERVICES ||--o{ UPSTREAM_PROBES : checks
  PROJECTS ||--o{ POLICY_VERSIONS : versions
  PROJECTS ||--o{ GATEWAY_REQUESTS : receives
  PROJECTS ||--o{ PROJECT_API_BANS : scopes
  USERS ||--o{ PROJECT_API_BANS : creates
  PROJECTS ||--o{ ONLINE_RULE_EVENTS : observes
  PROJECTS ||--o{ ONLINE_RULE_WINDOWS : groups
  PROJECTS ||--o{ ONLINE_OBSERVATION_GAPS : records_absent_intervals
  PROJECTS ||--o{ ONLINE_RULE_ACTIONS : controls
  PROJECT_TOKENS ||--o{ GATEWAY_REQUESTS : authenticates
  POLICY_VERSIONS ||--o{ GATEWAY_REQUESTS : snapshots
  POLICY_VERSIONS ||--o{ ONLINE_RULE_EVENTS : snapshots
  POLICY_VERSIONS ||--o{ ONLINE_RULE_WINDOWS : scopes
  POLICY_VERSIONS ||--o{ ONLINE_OBSERVATION_GAPS : scopes
  POLICY_VERSIONS o|--o{ ONLINE_RULE_ACTIONS : versions_rule_action
  ONLINE_RULE_WINDOWS ||--o{ ONLINE_OBSERVATION_GAPS : anchors_older_or_newer
  ONLINE_RULE_WINDOWS o|--o{ ONLINE_RULE_ACTIONS : supplies_adjacent_evidence
  GATEWAY_REQUESTS o|--o{ ONLINE_RULE_EVENTS : optional_call_source
  AUDIT_EVENTS o|--o| ONLINE_RULE_EVENTS : optional_denial_source
  GATEWAY_REQUESTS ||--o| IDEMPOTENCY_RECORDS : binds
  GATEWAY_REQUESTS ||--o{ CALL_TRANSITIONS : records
  GATEWAY_REQUESTS o|--o{ AUTOMATION_TASKS : triggers
  AUTOMATION_TASKS ||--o{ AUTOMATION_ATTEMPTS : executes
  AUTOMATION_TASKS ||--o{ AUTOMATION_ACTIONS : deduplicates
  AUTOMATION_TASKS ||--o| MANUAL_DISPOSITIONS : resolves
  PROJECTS ||--o{ MANUAL_DISPOSITIONS : records
  PROJECTS ||--o| CHANNEL_STATES : controls
  PROJECTS o|--o{ AUDIT_EVENTS : audits
  AUDIT_CHAIN_HEADS ||..o{ AUDIT_EVENTS : scope
  USERS o|--o{ AUDIT_EVENTS : acts
  USERS o|--o{ ONLINE_RULE_ACTIONS : manually_resumes

  USERS {
    uuid id PK
    string email UK
    string status
    string system_role
  }
  AUTHENTICATION_THROTTLES {
    bytes subject_digest PK
    int failure_count
    datetime blocked_until
  }
  PROJECTS {
    uuid id PK
    string name
    string status
  }
  MEMBERSHIPS {
    uuid id PK
    uuid project_id FK
    uuid user_id FK
    string role
  }
  PROJECT_TOKENS {
    uuid id PK
    uuid project_id FK
    bytes token_digest UK
    string status
  }
  GATEWAY_REQUESTS {
    uuid id PK
    string request_id UK
    uuid project_id FK
    uuid project_token_id FK
    uuid policy_version_id FK
    string request_digest
    string state
  }
  PROJECT_API_BANS {
    uuid id PK
    uuid project_id FK
    string operation
    datetime expires_at
    datetime revoked_at
    uuid created_by FK
    uuid revoked_by FK "nullable"
  }
  ONLINE_RULE_EVENTS {
    uuid id PK
    string operation_key UK
    uuid project_id FK
    uuid gateway_request_id FK "nullable except admitted/replay"
    uuid audit_event_id FK,UK "nullable except project_denied"
    uuid policy_version_id FK
    string kind
    int gateway_inflight
    datetime window_start
  }
  ONLINE_RULE_WINDOWS {
    uuid id PK
    uuid project_id FK
    uuid policy_version_id FK
    datetime window_start
    string rule_version
    string status
    string source_hash
  }
  ONLINE_OBSERVATION_GAPS {
    uuid id PK
    uuid project_id FK
    uuid policy_version_id FK
    uuid older_window_id FK "pair unique with newer"
    uuid newer_window_id FK "pair unique with older"
    string rule_version
    datetime from_inclusive
    datetime until_exclusive
    string status
    datetime detected_at
  }
  ONLINE_RULE_ACTIONS {
    uuid id PK
    string operation_key UK
    uuid project_id FK
    uuid policy_version_id FK "nullable for manual resume"
    string action_type
    uuid first_window_id FK "nullable for manual resume"
    uuid second_window_id FK "nullable for manual resume"
    string first_source_hash
    string second_source_hash
    uuid actor_user_id FK "nullable for automatic pause"
    string request_id
    string evidence_reference
  }
  AUTOMATION_TASKS {
    uuid id PK
    uuid project_id FK
    uuid gateway_request_id FK "nullable"
    string type
    string operation_key UK
    string status
  }
  MANUAL_DISPOSITIONS {
    uuid id PK
    uuid task_id FK,UK
    uuid actor_user_id FK
    string decision
  }
  AUDIT_EVENTS {
    uuid id PK
    uuid project_id FK "nullable"
    uuid actor_user_id FK "nullable"
    bigint chain_sequence
    bytes event_hash
  }
  UPSTREAM_PROBES {
    uuid id PK
    uuid project_id FK
    uuid upstream_service_id FK
    string outcome
  }
  NODE_HEARTBEATS {
    string instance_id PK
    string role
    datetime last_seen_at
  }
  AUDIT_CHAIN_HEADS {
    string scope_key PK
    bigint last_sequence
    bytes last_hash
  }
```

## 关键约束

图示选取[数据库迁移](../apps/api/src/database/migrations/)中的关键列。`UK` 表示单列唯一，联合唯一键和条件唯一索引见[数据模型](数据模型设计.md)。

- `gateway_requests.state` 映射为网关响应中的小写 `status`。核对任务关联调用，探活、恢复任务的 `gateway_request_id` 为空。通道记录按需创建，每项目至多一条。
- `online_rule_events` 的调用与拒绝审计来源互斥。自动暂停动作绑定策略和两个相邻窗口，人工恢复绑定操作者和证据引用。缺窗区间有较早、较晚两个锚点。图中同一来源表的成对窗口关系合并展示。
- 封禁的 `created_by` 必填，`revoked_by` 仅撤销时填写。审计允许无项目或无人类操作者。链头按项目 UUID 文本或 `__global__` 匹配，虚线表示逻辑关联。节流主体用 HMAC 摘要标识，节点心跳以实例为键。
- 同一项目与上游服务可保留多条历史凭据。第19项迁移限制 `superseded_at IS NULL` 的记录至多一条。
