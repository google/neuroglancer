/**
 * @license
 * Copyright 2017 Google Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { debounce, throttle } from "lodash-es";
import { StatusMessage } from "#src/status.js";
import { RefCounted } from "#src/util/disposable.js";
import { HttpError } from "#src/util/http_request.js";
import { bigintToStringJsonReplacer } from "#src/util/json.js";
import { getRandomHexString } from "#src/util/random.js";
import type { Trackable } from "#src/util/trackable.js";
import { getCachedJson } from "#src/util/trackable.js";

const DEBUG = false;

function getServerUrls() {
  const match = window.location.pathname.match(/^(.*)\/v\/([^/]+)/);
  if (match === null) {
    throw new Error("Failed to determine token from URL.");
  }
  const prefix = `${window.location.origin}${match[1]}`.replace(/\/+$/, "");
  const token = match[2];
  return {
    socket: `${prefix}/socket/${token}`,
    action: `${prefix}/action/${token}`,
    volumeInfo: `${prefix}/volume_response/${token}`,
    events: `${prefix}/events/${token}`,
    state: `${prefix}/state/${token}`,
    credentials: `${prefix}/credentials/${token}`,
  };
}

export class ClientStateSynchronizer extends RefCounted {
  clientGeneration = -1;
  lastServerState = "";
  lastServerGeneration = "";
  private needUpdate = false;
  private updateInProgress = false;
  private lastTracedDecision:
    | { generation: number; decision: string }
    | undefined;

  constructor(
    public client: Client,
    public state: Trackable,
    updateDelayMilliseconds: number | null,
    private traceStateUpdates = false,
  ) {
    super();
    if (updateDelayMilliseconds !== null) {
      this.registerDisposer(
        state.changed.add(
          this.registerCancellable(
            throttle(
              this.registerCancellable(
                debounce(() => this.handleStateChanged(), 0),
              ),
              updateDelayMilliseconds,
              { leading: false },
            ),
          ),
        ),
      );
    }
  }

  private traceDecision(
    generation: number,
    decision: "deferred" | "already handled" | "unchanged" | "POST",
  ) {
    if (
      !this.traceStateUpdates ||
      (this.lastTracedDecision?.generation === generation &&
        this.lastTracedDecision.decision === decision)
    ) {
      return;
    }
    this.lastTracedDecision = { generation, decision };
    console.info(
      `[screenshot-trace] browser shared state ${decision} generation=${generation}`,
    );
  }

  private async handleStateChanged() {
    this.needUpdate = true;
    if (this.updateInProgress) {
      this.traceDecision(this.state.changed.count, "deferred");
      return;
    }
    try {
      this.updateInProgress = true;
      while (this.needUpdate) {
        this.needUpdate = false;
        const clientGeneration = this.state.changed.count;
        if (clientGeneration === this.clientGeneration) {
          this.traceDecision(clientGeneration, "already handled");
          return;
        }
        const newStateJson = getCachedJson(this.state).value;
        const newStateEncoded = JSON.stringify(
          newStateJson,
          bigintToStringJsonReplacer,
        );
        if (newStateEncoded === this.lastServerState) {
          // Avoid sending back the exact same state just received from or sent to the server.  This
          // is also important for making things work in the presence of multiple simultaneous
          // clients.
          this.clientGeneration = clientGeneration;
          this.traceDecision(clientGeneration, "unchanged");
          return;
        }
        if (DEBUG) {
          console.log("Sending update due to mismatch: ", {
            newStateEncoded,
            lastServerState: this.lastServerState,
            lastServerGeneration: this.lastServerGeneration,
          });
        }
        try {
          this.traceDecision(clientGeneration, "POST");
          const previousServerGeneration = this.lastServerGeneration;
          const response = await fetch(this.client.urls.state, {
            method: "POST",
            body: JSON.stringify({
              s: newStateJson,
              g: clientGeneration,
              pg: previousServerGeneration,
              c: this.client.clientId,
            }),
          });
          if (this.traceStateUpdates) {
            console.info(
              `[screenshot-trace] browser shared state POST result generation=${clientGeneration} status=${response.status}`,
            );
          }
          if (response.status === 200) {
            const responseJson = await response.json();
            // An EventSource update may have arrived while the POST was in flight.
            if (this.lastServerGeneration === previousServerGeneration) {
              this.lastServerState = newStateEncoded;
              this.lastServerGeneration = responseJson.g;
              this.clientGeneration = clientGeneration;
            }
          } else if (response.status === 412) {
            // Do nothing, updated state will be received via the `EventSource`.
          } else {
            throw HttpError.fromResponse(response);
          }
        } catch (e) {
          console.log("Failed to send state update", e);
          return;
        }
      }
    } finally {
      this.updateInProgress = false;
    }
  }

  setServerState(state: any, generation: string) {
    const trackable = this.state;
    trackable.reset();
    trackable.restoreState(state);
    this.lastServerState = JSON.stringify(state);
    this.clientGeneration = trackable.changed.count;
    this.lastServerGeneration = generation;
    if (this.traceStateUpdates) {
      console.info(
        `[screenshot-trace] browser applied server shared state generation=${this.clientGeneration}`,
      );
    }
  }
}

export class ClientStateReceiver extends RefCounted {
  private numConnectionFailures = 0;
  status = this.registerDisposer(new StatusMessage(true));
  waitingToReconnect = -1;
  eventSource: EventSource | undefined;

  constructor(
    public client: Client,
    public states: Map<string, ClientStateSynchronizer>,
  ) {
    super();
    this.connect();
  }

  disposed() {
    this.eventSource?.close();
    if (this.waitingToReconnect !== -1) {
      clearInterval(this.waitingToReconnect);
      this.waitingToReconnect = -1;
    }
  }

  connect() {
    this.status.setText("Connecting to Python server");
    this.status.setVisible(true);
    const url = new URL(this.client.urls.events);
    url.searchParams.set("c", this.client.clientId);
    for (const [key, synchronizer] of this.states) {
      url.searchParams.set(`g${key}`, synchronizer.lastServerGeneration);
    }
    const eventSource = (this.eventSource = new EventSource(url.toString()));
    eventSource.onmessage = (ev: MessageEvent<string>) => {
      const msg = JSON.parse(ev.data);
      if (DEBUG) {
        console.log("got message", msg);
      }
      const generation = msg.g;
      const key = msg.k;
      const state = msg.s;
      const synchronizer = this.states.get(key);
      if (synchronizer === undefined) {
        console.log("unexpected state update for key: ", key);
        return;
      }
      synchronizer.setServerState(state, generation);
    };
    eventSource.onerror = () => {
      console.log("python state event source disconnected");
      eventSource.close();
      this.eventSource = undefined;
      const reconnectionDelay = Math.min(
        30000,
        100 * 2 ** Math.min(20, this.numConnectionFailures),
      );
      const reconnectTime = Date.now() + reconnectionDelay;
      ++this.numConnectionFailures;
      this.status.setVisible(true);
      const updateStatus = (remaining: number) => {
        this.status.setText(
          "Disconnected from Python server.  " +
            `Retrying in ${Math.ceil(remaining / 1000)} seconds.`,
        );
      };
      this.waitingToReconnect = window.setInterval(() => {
        const remaining = reconnectTime - Date.now();
        if (remaining < 0) {
          window.clearInterval(this.waitingToReconnect);
          this.waitingToReconnect = -1;
          this.connect();
        } else {
          updateStatus(remaining);
        }
      }, 1000);
      updateStatus(reconnectionDelay);
    };
    eventSource.onopen = () => {
      this.status.setVisible(false);
      console.log("python state event source connected");
      this.numConnectionFailures = 0;
    };
  }
}

export class Client {
  urls = getServerUrls();
  clientId = getRandomHexString();

  constructor(private traceVolumes = false) {}

  sendActionNotification(action: string, state: any) {
    fetch(this.urls.action, {
      method: "POST",
      body: JSON.stringify({ action, state }, bigintToStringJsonReplacer),
    });
  }

  sendVolumeInfoNotification(requestId: string, info: any) {
    this.postVolumeReply(
      requestId,
      `${this.urls.volumeInfo}/${requestId}/info`,
      JSON.stringify(info, bigintToStringJsonReplacer),
    );
  }

  sendVolumeChunkNotification(requestId: string, info: any) {
    const { data, ...params } = info;
    this.postVolumeReply(
      requestId,
      `${this.urls.volumeInfo}/${requestId}/chunk?p=${encodeURIComponent(
        JSON.stringify(params, bigintToStringJsonReplacer),
      )}`,
      data,
    );
  }

  private postVolumeReply(requestId: string, url: string, body?: BodyInit) {
    if (this.traceVolumes) {
      console.info(`[volume-trace] browser reply POST id=${requestId}`);
    }
    const response = fetch(url, { method: "POST", body });
    if (!this.traceVolumes) return;
    response.then(
      ({ status }) => {
        console.info(
          `[volume-trace] browser reply POST id=${requestId} status=${status}`,
        );
      },
      (error) => {
        console.error(
          `[volume-trace] browser reply POST failed id=${requestId}`,
          error,
        );
      },
    );
  }
}
