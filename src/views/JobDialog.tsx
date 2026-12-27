import { sourceTimeLabel } from "../source-time";
import { ArrowRight } from "lucide-react";
import { Dialog } from "../components";
import { callerSummary, WorkloadDetails } from "../caller-identity";
import { DecisionView } from "../editors";
import { durationLabel, requestTimingLabel } from "../performance-format";
import { workloadLabel } from "../workload";
import type { Job } from "../types";
import { credentialLabel, repairAdvice, resultReason } from "./request-result";
import "./traffic.css";

type Props = {
  job: Job;
  onClose: () => void;
  onPolicy?: (clientId?: string) => void;
  onAccounts?: () => void;
};

export function JobDialog({ job, onClose, onPolicy, onAccounts }: Props) {
  const reason = resultReason(job);
  const advice = repairAdvice(job);
  const policyId = job.caller?.policy_id;
  const account =
    job.status === "limited" ||
    job.caller?.account_id ||
    job.decision?.error?.toLowerCase().includes("account");
  const attempts = job.attempts || [];
  const total = job.attempt_count ?? attempts.length;
  return (
    <Dialog
      title={job.decision ? "Routing decision" : "Request details"}
      onClose={onClose}
      wide
    >
      <div className="dialog-body request-details">
        <div className="request-path">
          <span>
            {job.caller ? workloadLabel(job.caller) : "Caller not recorded"}
          </span>
          <ArrowRight size={16} />
          <strong>
            {job.requested || job.decision?.route || job.protocol || "Request"}
          </strong>
          <ArrowRight size={16} />
          <span>{job.engine || job.engine_id || "Unserved"}</span>
        </div>
        <div className="request-meta">
          <span className={"status-dot " + job.status} />
          {job.status}
          {job.http_status && <span>HTTP {job.http_status}</span>}
          <span>{sourceTimeLabel(job.ts)}</span>
          <span>
            {job.elapsed_ms != null
              ? `${(job.elapsed_ms / 1000).toFixed(2)} seconds`
              : ""}
          </span>
        </div>
        <section className="request-resolution">
          {reason && <strong>{reason}</strong>}
          <p>
            {credentialLabel(job)}
            {policyId && !account && job.client && (
              <> · Permission policy: {job.client}</>
            )}
          </p>
          {advice && <p>{advice}</p>}
          {account && onAccounts && (
            <button onClick={onAccounts}>Review accounts</button>
          )}
          {!account && job.status === "denied" && onPolicy && (
            <button onClick={() => onPolicy(policyId || undefined)}>
              {policyId ? "Review matched policy" : "Review caller policies"}
            </button>
          )}
        </section>
        <p className="hint">
          Source:{" "}
          {job.caller?.source_label &&
            job.caller.source_label !== job.caller.source_address && (
              <>{job.caller.source_label} · </>
            )}
          {job.caller ? callerSummary(job.caller) : "Not recorded"}
          {job.caller?.account_id && <> · Account: {job.caller.name}</>}
          {!policyId && job.client && <> · Access evaluated as: {job.client}</>}
        </p>
        {job.caller && <WorkloadDetails caller={job.caller} />}
        {job.model && <p className="observed-model">{job.model}</p>}
        {job.usage && <p className="hint">{usageLabel(job.usage)}</p>}
        <p className="hint">
          Request <code>{job.id}</code> ·{" "}
          {job.protocol || (job.stream ? "Stream" : "JSON")}
        </p>
        {job.performance && (
          <p className="hint">
            {requestTimingLabel(job.performance)}
            {job.performance.stream && (
              <>
                {" "}
                · Engine response {durationLabel(job.performance.upstream_ms)}
              </>
            )}
          </p>
        )}
        {job.status === "orphaned" && (
          <p className="hint">
            The router found no live owner for request {job.id}
            {job.orphaned_at && ` on ${sourceTimeLabel(job.orphaned_at)}`}.
            {job.previous_status &&
              ` Last known status was ${job.previous_status}.`}{" "}
            The final outcome is unknown.
          </p>
        )}
        {job.status === "limited" && (
          <p className="hint">Refused by account limit: {job.limit?.code}</p>
        )}
        {attempts.length > 0 && (
          <>
            <h3>Attempts ({total})</h3>
            {total > attempts.length && (
              <p className="hint">
                Showing the first and the {attempts.length - 1} most recent
                attempts.
              </p>
            )}
            {attempts.map((a, i) => (
              <div className="attempt" key={i}>
                <span>{i === 0 ? 1 : total - attempts.length + i + 1}</span>
                <div>
                  <strong>{a.engine}</strong>
                  <small>{a.model}</small>
                  {a.queue_ms !== undefined && (
                    <small>Queue {durationLabel(a.queue_ms)}</small>
                  )}
                </div>
                <span>
                  {a.error ||
                    (a.http_status
                      ? `HTTP ${a.http_status}`
                      : a.status || "Waiting")}
                </span>
              </div>
            ))}
          </>
        )}
        {job.decision ? (
          <>
            <h3>Policy at request time</h3>
            <DecisionView decision={job.decision} />
          </>
        ) : (
          <p className="hint">
            {job.native_job_state || "No routing decision recorded"}
            {job.code && ` · ${job.code}`}
          </p>
        )}
        <p className="hint">
          Request history contains routing metadata. Prompts and responses are
          not recorded unless an operator starts a bounded debug capture window
          in Traffic. Credential headers and known credential fields are
          redacted.
        </p>
      </div>
    </Dialog>
  );
}

function usageLabel(usage: {
  prompt_tokens: number;
  completion_tokens: number;
  estimated: boolean;
}) {
  const total = usage.prompt_tokens + usage.completion_tokens;
  const prefix = usage.estimated ? "≈ " : "";
  const prompt = usage.prompt_tokens.toLocaleString("en-US");
  const completion = usage.completion_tokens.toLocaleString("en-US");
  return (
    prefix +
    total.toLocaleString("en-US") +
    " tokens (" +
    prompt +
    " prompt + " +
    completion +
    " completion)"
  );
}
