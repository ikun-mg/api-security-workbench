# UML 领域类图

![API 安全调用与自动化管控系统领域类图](assets/uml/domain-class.png)

[查看 SVG 源图](assets/uml/领域类图.svg)

```mermaid
classDiagram
  class User {
    +UUID id
    +string email
    +UserStatus status
    +SystemRole systemRole
  }
  class UserSession {
    +UUID id
    +bytes tokenDigest
    +datetime reauthenticatedAt
    +datetime revokedAt
  }
  class Project {
    +UUID id
    +string name
    +ProjectStatus status
  }
  class Membership {
    +ProjectRole role
  }
  class ProjectToken {
    +UUID id
    +bytes tokenDigest
    +TokenStatus status
    +datetime expiresAt
  }
  class PolicyVersion {
    +UUID id
    +int version
    +json rules
  }
  class GatewayRequest {
    +UUID id
    +string requestId
    +string requestDigest
    +CallStatus status
    +string upstreamResponseId
  }
  class ProjectApiBan {
    +UUID projectId
    +GatewayOperation operation
    +datetime expiresAt
    +datetime revokedAt
    +UUID createdBy
  }
  class OnlineRuleEvent {
    +UUID id
    +string operationKey
    +EventKind kind
    +UUID gatewayRequestId optional
    +UUID auditEventId optional
    +int gatewayInflight
    +datetime windowStart
  }
  class OnlineRuleWindow {
    +UUID id
    +string ruleVersion
    +WindowStatus status
    +string sourceHash
  }
  class OnlineObservationGap {
    +UUID id
    +UUID olderWindowId
    +UUID newerWindowId
    +datetime fromInclusive
    +datetime untilExclusive
    +GapStatus status
    +datetime detectedAt
  }
  class OnlineRuleAction {
    +UUID id
    +string operationKey
    +ActionType actionType
    +UUID firstWindowId optional
    +UUID secondWindowId optional
    +string sourceHashes
    +UUID actorUserId optional
    +string evidenceReference optional
  }
  class IdempotencyRecord {
    +string key
    +string requestDigest
  }
  class CallTransition {
    +string operationId
    +CallStatus fromStatus
    +CallStatus toStatus
  }
  class AutomationTask {
    +UUID id
    +TaskType type
    +TaskStatus status
    +datetime leaseExpiresAt
  }
  class AutomationAttempt {
    +int attemptNumber
    +string workerId
    +AttemptResult result
  }
  class ManualDisposition {
    +DispositionDecision decision
    +string reason
    +string evidenceReference
  }
  class ChannelState {
    +ChannelStatus status
    +int consecutiveFailures
  }
  class AuditEvent {
    +long chainSequence
    +bytes previousHash
    +bytes eventHash
  }
  class GatewayService {
    +submit()
    +getStatus()
  }
  class OnlineRuleWorker {
    +runOne()
    +recordOneGap()
  }
  class ChannelControlService {
    +resume()
  }
  class AutomationService {
    +claimTask()
    +reconcileCall()
    +evaluateRecovery()
  }
  class ManualDispositionService {
    +dispose()
  }

  User "1" --> "0..*" UserSession
  User "1" --> "0..*" Membership
  Project "1" --> "0..*" Membership
  Project "1" --> "0..*" ProjectToken
  Project "1" --> "0..*" PolicyVersion
  Project "1" --> "0..*" GatewayRequest
  Project "1" --> "0..*" ProjectApiBan
  User "1" --> "0..*" ProjectApiBan : creates_or_revokes
  Project "1" --> "0..*" OnlineRuleWindow
  Project "1" --> "0..*" OnlineObservationGap
  Project "1" --> "0..*" OnlineRuleAction
  PolicyVersion "1" --> "0..*" OnlineRuleAction
  OnlineRuleWindow "0..2" --> "0..1" OnlineRuleAction : pair_evidence
  OnlineRuleWindow "2" --> "0..*" OnlineObservationGap : real_anchors
  User "0..1" --> "0..*" OnlineRuleAction : human_recovery
  Project "1" --> "1" ChannelState
  GatewayRequest "1" --> "0..1" IdempotencyRecord
  GatewayRequest "1" --> "1..*" CallTransition
  GatewayRequest "1" --> "0..*" AutomationTask
  GatewayRequest "0..1" --> "0..*" OnlineRuleEvent : admission_or_replay_source
  AuditEvent "0..1" --> "0..1" OnlineRuleEvent : denial_audit_source
  OnlineRuleWindow "1" --> "0..*" OnlineRuleEvent
  AutomationTask "1" --> "0..*" AutomationAttempt
  AutomationTask "1" --> "0..1" ManualDisposition
  Project "1" --> "0..*" AuditEvent
  GatewayService ..> GatewayRequest
  GatewayService ..> ProjectApiBan : admission_check
  GatewayService ..> IdempotencyRecord
  GatewayService ..> OnlineRuleEvent
  GatewayService ..> AuditEvent : atomic_denial
  OnlineRuleWorker ..> OnlineRuleWindow
  OnlineRuleWorker ..> OnlineObservationGap : detect_and_supersede
  OnlineRuleWorker ..> OnlineRuleAction : automatic_pause
  OnlineRuleWorker ..> ChannelState : atomic_pause
  OnlineRuleWorker ..> GatewayRequest
  AutomationService ..> AutomationTask
  AutomationService ..> ChannelState
  ChannelControlService ..> ChannelState
  ChannelControlService ..> OnlineRuleAction
  ManualDispositionService ..> ManualDisposition
```

## 说明

该图是领域视角而非自动生成的完整 TypeScript API。字段只保留决定安全与一致性的部分；实际列、索引和检查约束以 `access.entities.ts` 及迁移为准。第23轮观察实体仅在显式隔离模式验证，未提供在线告警、处置或 UI。服务依赖实体不表示控制器可绕过 Guard、事务内重授权或项目锁。
