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
    +string status
    +datetime expiresAt
  }
  class PolicyVersion {
    +UUID id
    +int version
    +string allowedEndpoint
    +string allowedModel
    +int maxConcurrency
    +int maxRequestsPerMinute
    +int maxInputChars
  }
  class GatewayRequest {
    +UUID id
    +string requestId
    +string requestDigest
    +GatewayState state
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
    +OnlineRuleEventKind kind
    +UUID gatewayRequestId optional
    +UUID auditEventId optional
    +int gatewayInflight
    +datetime windowStart
  }
  class OnlineRuleWindow {
    +UUID id
    +string ruleVersion
    +OnlineRuleWindowStatus status
    +string sourceHash
  }
  class OnlineObservationGap {
    +UUID id
    +UUID olderWindowId
    +UUID newerWindowId
    +datetime fromInclusive
    +datetime untilExclusive
    +string status
    +datetime detectedAt
  }
  class OnlineRuleAction {
    +UUID id
    +string operationKey
    +string actionType
    +UUID firstWindowId optional
    +UUID secondWindowId optional
    +string firstSourceHash optional
    +string secondSourceHash optional
    +UUID actorUserId optional
    +string evidenceReference optional
  }
  class IdempotencyRecord {
    +string key
    +string requestDigest
  }
  class CallTransition {
    +string operationId
    +GatewayState fromState optional
    +GatewayState toState
  }
  class AutomationTask {
    +UUID id
    +UUID gatewayRequestId optional
    +string type
    +AutomationTaskStatus status
    +datetime leaseExpiresAt
  }
  class AutomationAttempt {
    +int attemptNumber
    +string workerId
    +string outcome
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
    +create()
    +get()
  }
  class OnlineRuleWorker {
    +runOne()
    +recordOneGap()
  }
  class ChannelControlService {
    +resume()
  }
  class AutomationService {
    +runOne()
    -claim()
    -reconcile()
    -probe()
    -evaluateRecovery()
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
  User "1" --> "0..*" ProjectApiBan : creates
  Project "1" --> "0..*" OnlineRuleWindow
  Project "1" --> "0..*" OnlineObservationGap
  Project "1" --> "0..*" OnlineRuleAction
  PolicyVersion "0..1" --> "0..*" OnlineRuleAction
  OnlineRuleWindow "0..2" --> "0..*" OnlineRuleAction : pair_evidence
  OnlineRuleWindow "2" --> "0..*" OnlineObservationGap : real_anchors
  User "0..1" --> "0..*" OnlineRuleAction : human_recovery
  Project "1" --> "0..1" ChannelState
  GatewayRequest "1" --> "0..1" IdempotencyRecord
  GatewayRequest "1" --> "1..*" CallTransition
  GatewayRequest "0..1" --> "0..*" AutomationTask
  GatewayRequest "0..1" --> "0..*" OnlineRuleEvent : admission_or_replay_source
  AuditEvent "0..1" --> "0..1" OnlineRuleEvent : denial_audit_source
  OnlineRuleWindow "0..1" ..> "0..*" OnlineRuleEvent : projection
  AutomationTask "1" --> "0..*" AutomationAttempt
  AutomationTask "1" --> "0..1" ManualDisposition
  Project "0..1" --> "0..*" AuditEvent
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

字段和方法选自[实体定义](../apps/api/src/access/access.entities.ts)和对应服务。窗口由事件按项目、策略与分钟投影。自动暂停引用两个窗口，人工恢复不引用窗口。规则动作只对获准的受控 Harness 项目开放，默认关闭。服务依赖箭头不表示可以绕过授权。
