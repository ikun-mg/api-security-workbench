<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { expectationFor, GATES, matches, SCENARIOS, stoppedAt,
  type Expectation, type Flow, type Operation, type Scenario, type SendResult } from '../workbench/flow';

const MODEL = 'gpt-4.1-mini-2025-04-14';
const MAX_GENERATED_INPUT = 200_000;
type Payload = { model: string; input: string; max_output_tokens: number; client_request_id: string };
type Sent = { key: string; payload: Payload; operation: Operation };
type Entry = { id: number; scenario: Scenario; operation: Operation; at: string; ms: number; expected: Expectation;
  result: SendResult; receipts: number | null; receiptNote: string };

const props = defineProps<{ sessionToken: string; projectId: string; projectToken: string; flow: Flow | null; canInjectFaults: boolean }>();
const emit = defineEmits<{ 'update:projectToken': [value: string]; settled: []; 'open-call': [requestId: string]; 'go-access': []; 'session-expired': [] }>();

const text = ref('请用一句话介绍网络安全');
const operation = ref<Operation>('RESPONSES');
const busy = ref('');
const error = ref('');
const entries = ref<Entry[]>([]);
const selectedId = ref(0);
const lastSent = ref<Sent | null>(null);
const batch = ref<{ label: string; done: number; total: number; tally: Record<string, number>; waiting: boolean; note: string } | null>(null);
let sequence = 0;
let generation = 0;

const rejected = SCENARIOS.find(item => item.id === 'rejected')!;
const groups = computed(() => [...new Set(SCENARIOS.map(item => item.group))].map(name => ({ name, items: SCENARIOS.filter(item => item.group === name) })));
const current = computed(() => entries.value.find(item => item.id === selectedId.value) ?? null);
const stop = computed(() => current.value ? stoppedAt(current.value.result) : undefined);
const verdict = computed(() => current.value ? matches(current.value.expected, current.value.result, current.value.receipts) : null);
const gates = computed(() => {
  const at = stop.value;
  const index = at ? GATES.indexOf(at) : at === null ? GATES.length : -1;
  return GATES.map((name, i) => ({ name, state: index < 0 ? 'unknown' : i < index ? 'passed' : i === index ? (current.value?.result.replayed ? 'answered' : 'stopped') : 'skipped' }));
});
const upstreamState = computed(() => {
  if (!current.value) return '';
  if (stop.value === undefined) return '无法判断';
  if (stop.value !== null) return current.value.result.replayed ? '未再次调用' : '未到达';
  return ({ execution_confirmed: '已执行', execution_unknown: '结果未知，交后台核对', confirmed_not_executed: '明确未执行' } as Record<string, string>)[current.value.result.status] ?? current.value.result.status;
});

function blockedReason(scenario: Scenario): string {
  if (scenario.id !== 'bad-token' && !props.projectToken) return '先填写项目令牌';
  if ((scenario.id === 'replay' || scenario.id === 'conflict') && !lastSent.value) return '先发一次正常调用';
  if (scenario.id === 'too-long') {
    const limit = props.flow?.gateway?.policy?.max_input_chars;
    if (!limit) return '读取不到策略上限';
    if (limit >= MAX_GENERATED_INPUT) return '策略上限过大，请先收紧策略';
  }
  if (scenario.fault && !props.canInjectFaults) return '仅负责人和管理员可用';
  if (scenario.fault && props.flow?.system.harness !== 'READY') return '模拟上游未就绪';
  return '';
}

async function platform<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/v1/projects/${props.projectId}${path}`, { ...init, cache: 'no-store',
    headers: { accept: 'application/json', authorization: `Bearer ${props.sessionToken}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
  if (response.status === 401) { emit('session-expired'); throw new Error('会话已失效'); }
  if (!response.ok) throw new Error(`请求失败（${response.status}）`);
  return response.json() as Promise<T>;
}
async function gateway(sent: Sent, token: string): Promise<SendResult> {
  // This 401 belongs to the project token under test, not to the signed-in user.
  const response = await fetch(`/api/v1/gateway/${sent.operation === 'RESPONSES' ? 'responses' : 'harness-echo'}`, {
    method: 'POST', cache: 'no-store', body: JSON.stringify(sent.payload),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${token}`, 'idempotency-key': sent.key },
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  const reached = typeof body.status === 'string';
  return { http: response.status, code: typeof body.code === 'string' ? body.code : '', replayed: body.replayed === true,
    requestId: reached && typeof body.request_id === 'string' ? body.request_id : null, status: reached ? String(body.status) : '' };
}
async function prepare(scenario: Scenario): Promise<Sent> {
  if (scenario.id === 'replay') return lastSent.value!;
  if (scenario.id === 'conflict') return { ...lastSent.value!, payload: { ...lastSent.value!.payload, input: `${lastSent.value!.payload.input}（内容已改动）` } };
  const clientRequestId = scenario.fault
    ? (await platform<{ client_request_id: string }>('/harness-scenarios', { method: 'POST', body: JSON.stringify({ scenario: scenario.fault }) })).client_request_id
    : `wb-${crypto.randomUUID()}`;
  return { key: clientRequestId, operation: operation.value, payload: {
    model: scenario.id === 'model' ? 'model-not-allowed' : MODEL,
    input: scenario.id === 'too-long' ? '长'.repeat(props.flow!.gateway!.policy!.max_input_chars + 1) : text.value,
    max_output_tokens: 32, client_request_id: clientRequestId } };
}

async function run(scenario: Scenario): Promise<void> {
  if (busy.value || blockedReason(scenario)) return;
  const active = generation;
  busy.value = scenario.id;
  error.value = '';
  try {
    const sent = await prepare(scenario);
    const expected = expectationFor(scenario, props.flow, sent.operation);
    const started = performance.now();
    const result = await gateway(sent, scenario.id === 'bad-token' ? 'prj_invalid-token-for-workbench-check' : props.projectToken);
    const ms = Math.round(performance.now() - started);
    let receipts: number | null = null;
    let receiptNote = '';
    try {
      receipts = (await platform<{ received: number }>(`/observability/upstream-receipts?client_request_id=${encodeURIComponent(sent.payload.client_request_id)}`)).received;
    } catch (caught) { receiptNote = caught instanceof Error ? caught.message : '读取失败'; }
    if (active !== generation) return;
    if (scenario.id === 'normal' && result.requestId) lastSent.value = sent;
    const entry: Entry = { id: ++sequence, scenario, operation: sent.operation, at: new Date().toLocaleTimeString('zh-CN'), ms, expected, result, receipts, receiptNote };
    entries.value = [entry, ...entries.value].slice(0, 12);
    selectedId.value = entry.id;
    emit('settled');
  } catch (caught) { if (active === generation) error.value = caught instanceof Error ? caught.message : '发送失败'; }
  finally { if (active === generation) busy.value = ''; }
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Real sequential traffic. The abnormal mix clears both online-rule thresholds without exceeding a 60/min policy. */
async function runBatch(kind: 'steady' | 'abnormal'): Promise<void> {
  if (busy.value || !props.projectToken) return;
  const active = generation;
  const minutes = kind === 'abnormal' ? 2 : 1;
  const plan: Array<'normal' | 'rejected' | 'replay'> = kind === 'steady' ? Array(12).fill('normal')
    : [...Array(8).fill('normal'), ...Array(4).fill('rejected'), ...Array(4).fill('replay')];
  busy.value = kind;
  error.value = '';
  batch.value = { label: kind === 'steady' ? '正常流量' : '故障与重试流量', done: 0, total: plan.length * minutes, tally: {}, waiting: false, note: '' };
  try {
    for (let minute = 0; minute < minutes; minute += 1) {
      // Each round must fit inside one UTC minute because the rule evaluates whole-minute windows.
      const elapsed = Date.now() % 60_000;
      if (kind === 'abnormal' && (minute > 0 || elapsed > 40_000)) {
        batch.value.waiting = true;
        await wait(60_000 - elapsed + 500);
        if (active !== generation) return;
        batch.value.waiting = false;
      }
      let previous: Sent | null = null;
      for (const step of plan) {
        const sent: Sent = step === 'replay' && previous ? previous : await prepare(SCENARIOS.find(item => item.id === (step === 'rejected' ? 'rejected' : 'normal'))!);
        if (step === 'normal') previous = sent;
        const result = await gateway(sent, props.projectToken);
        if (active !== generation) return;
        const label = result.replayed ? '返回原结果' : result.http === 200 ? '已执行' : result.code || `HTTP ${result.http}`;
        batch.value.tally[label] = (batch.value.tally[label] ?? 0) + 1;
        batch.value.done += 1;
      }
      emit('settled');
    }
    if (kind === 'abnormal') batch.value.note = '两轮已发完。规则要等窗口起点满 3 分钟才评估，约 3～4 分钟后看「在线检测」和「自动处置」。';
  } catch (caught) { if (active === generation) error.value = caught instanceof Error ? caught.message : '批量发送中断'; }
  finally { if (active === generation) busy.value = ''; }
}

function reset(): void {
  generation += 1;
  busy.value = ''; error.value = ''; entries.value = []; lastSent.value = null; batch.value = null; selectedId.value = 0;
}
watch(() => [props.projectId, props.sessionToken], reset);
onBeforeUnmount(() => { generation += 1; });
</script>

<template>
  <section class="gateway-console" aria-label="网关请求操作台">
    <div class="panel console-send">
      <div class="section-title"><div><h2>发送请求</h2></div><span>经真实网关，上游为模拟服务</span></div>
      <div class="console-fields">
        <label>项目令牌<input type="password" autocomplete="off" :value="projectToken" placeholder="在「项目接入」签发后会自动带入" @input="emit('update:projectToken', ($event.target as HTMLInputElement).value.trim())"></label>
        <p v-if="!projectToken" class="field-help">还没有令牌？<button type="button" class="link" @click="emit('go-access')">去签发一个</button></p>
        <label>接口<select v-model="operation"><option value="RESPONSES">Responses 调用</option><option value="HARNESS_ECHO">Harness Echo（对照接口）</option></select></label>
        <label>请求内容<textarea v-model="text" rows="2" maxlength="2000"></textarea></label>
      </div>
      <div v-for="group in groups" :key="group.name" class="scenario-group">
        <h3>{{ group.name }}</h3>
        <div class="scenario-list">
          <button v-for="item in group.items" :key="item.id" type="button" class="scenario" :disabled="!!busy || !!blockedReason(item) || !text" :data-scenario="item.id" @click="run(item)">
            <strong>{{ busy === item.id ? '发送中…' : item.name }}</strong><small>{{ blockedReason(item) || item.hint }}</small>
          </button>
          <button v-if="group.name === '正常请求'" type="button" class="scenario" :disabled="!!busy || !projectToken || !text" data-batch="steady" @click="runBatch('steady')"><strong>连续正常流量</strong><small>{{ projectToken ? '连发 12 次正常调用' : '先填写项目令牌' }}</small></button>
          <button v-if="group.name === '模拟上游异常'" type="button" class="scenario" :disabled="!!busy || !!blockedReason(rejected) || !text" data-batch="abnormal" @click="runBatch('abnormal')"><strong>故障加重试流量</strong><small>{{ blockedReason(rejected) || '跨两分钟，触发在线检测' }}</small></button>
        </div>
      </div>
        <div v-if="batch" class="batch" role="status">
          <progress :value="batch.done" :max="batch.total"></progress>
          <span>{{ batch.label }} {{ batch.done }}/{{ batch.total }}{{ batch.waiting ? '，等待下一分钟开始' : '' }}</span>
          <span v-for="(count, label) in batch.tally" :key="label">{{ label }} {{ count }}</span>
          <p v-if="batch.note" class="field-help">{{ batch.note }}</p>
        </div>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
    </div>

    <div class="panel console-result">
      <div class="section-title"><div><h2>检查过程</h2></div><span v-if="current">{{ current.scenario.name }} · {{ current.at }} · {{ current.ms }} ms</span></div>
      <p v-if="!current" class="empty">选一种请求发送，这里会显示它通过了哪些检查、停在哪一关，以及模拟上游实际收到几次。</p>
      <template v-else>
        <p :class="['verdict', verdict === null ? 'partial' : verdict ? 'pass' : 'fail']" role="status">
          {{ verdict === null ? '返回符合预期，上游收件未能核对' : verdict ? '符合预期' : '与预期不符' }}<span v-if="current.expected.because">（{{ current.expected.because }}）</span>
        </p>
        <ol class="gates">
          <li v-for="gate in gates" :key="gate.name" :class="gate.state"><span>{{ gate.name }}</span><small>{{ { passed: '通过', stopped: '在此拦截', answered: '返回原结果', skipped: '未执行', unknown: '无法判断' }[gate.state] }}</small></li>
          <li :class="['upstream', stop === null ? 'passed' : 'skipped']"><span>模拟上游</span><small>{{ upstreamState }}</small></li>
        </ol>
        <table class="compare"><thead><tr><th></th><th>预期</th><th>实际</th></tr></thead><tbody>
          <tr><th scope="row">返回码</th><td>{{ current.expected.http }}</td><td>{{ current.result.http }}</td></tr>
          <tr><th scope="row">原因码</th><td><code>{{ current.expected.code ?? '—' }}</code></td><td><code>{{ current.result.code || '—' }}</code></td></tr>
          <tr><th scope="row">上游累计收到</th><td>{{ current.expected.receipts }} 次</td><td>{{ current.receipts === null ? current.receiptNote : `${current.receipts} 次` }}</td></tr>
        </tbody></table>
        <p class="field-help">检查顺序取自网关源码，停留位置由返回码对应得出。收件次数由模拟上游独立记录，按同一请求编号累计。</p>
        <button v-if="current.result.requestId" type="button" class="quiet open-call" @click="emit('open-call', current.result.requestId)">查看这次调用的完整记录</button>
      </template>
      <ul v-if="entries.length > 1" class="sent-list" aria-label="本次会话发送记录">
        <li v-for="item in entries" :key="item.id"><button type="button" :aria-pressed="item.id === selectedId" @click="selectedId = item.id"><span>{{ item.at }}</span><strong>{{ item.scenario.name }}</strong><code>{{ item.result.http }}</code></button></li>
      </ul>
    </div>
  </section>
</template>
