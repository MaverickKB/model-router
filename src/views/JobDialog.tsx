import { sourceTimeLabel } from "../source-time";
import { ArrowRight } from "lucide-react";
import { Dialog, timeLabel } from "../components";
import { callerSummary, WorkloadDetails } from "../caller-identity";
import { DecisionView } from "../editors";
import { requestTimingLabel } from "../performance-format";
import { workloadLabel } from "../workload";
import type { Job } from "../types";
export function JobDialog({ job, onClose }: { job: Job; onClose: () => void }) {
  return (
    <Dialog title={job.decision ? "Routing decision" : "Request details"} onClose={onClose} wide>
      <div className="dialog-body">
        <div className="request-path">
          <span>
            {job.caller ? workloadLabel(job.caller) : "Caller not recorded"}
          </span>
          <ArrowRight size={16} />
          <strong>{job.requested || job.protocol}</strong>
          <ArrowRight size={16} />
          <span>{job.engine || job.engine_id || "Unserved"}</span>
        </div>
        <div className="request-meta">
          <span className={"status-dot " + job.status} />
          {job.status}
          <span>{timeLabel(job.ts)}</span>
          <span>
            {job.elapsed_ms != null
              ? `${(job.elapsed_ms / 1000).toFixed(2)} seconds`
              : ""}
          </span>
        </div>
        <p className="hint">
          Source: {job.caller?.source_label && job.caller.source_label !== job.caller.source_address && (
            <>{job.caller.source_label} · </>
          )}
          {job.caller ? callerSummary(job.caller) : "Not recorded"} ·
          {job.caller?.account_id && <> Account: {job.caller.name} ·</>}
          Permission policy: {job.client || "Not recorded"}
        </p>
        {job.caller && <WorkloadDetails caller={job.caller} />}
        {job.model && <p className="observed-model">{job.model}</p>}
        {job.usage && <p className="hint">{usageLabel(job.usage)}</p>}
        {job.performance && (
          <p className="hint">{requestTimingLabel(job.performance)}</p>
        )}
        {job.status === "orphaned" && (
          <p className="hint">
            The router found no live owner for request {job.id}
            {job.orphaned_at && ` on ${sourceTimeLabel(job.orphaned_at)}`}.
            {job.previous_status && ` Last known status was ${job.previous_status}.`}
            {" "}The final outcome is unknown.
          </p>
        )}
        {job.status === "limited" && (
          <p className="hint">Refused by account limit: {job.limit?.code}</p>
        )}
        {job.attempts && job.attempts.length > 0 && (
          <>
            <h3>Attempts</h3>
            {job.attempts.map((a, i) => (
              <div className="attempt" key={i}>
                <span>{i + 1}</span>
                <div>
                  <strong>{a.engine}</strong>
                  <small>{a.model}</small>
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
