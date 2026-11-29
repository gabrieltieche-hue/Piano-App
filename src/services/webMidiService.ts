export interface MidiDeviceStatus {
  supported: boolean;
  connected: boolean;
  deviceNames: string[];
  isYamaha: boolean;
}

export interface MidiCallbacks {
  onNoteOn: (midi: number, velocity: number) => void;
  onNoteOff: (midi: number) => void;
  onSustainChange: (down: boolean) => void;
  onStatusChange: (status: MidiDeviceStatus) => void;
}

class WebMidiManager {
  private access: MIDIAccess | null = null;
  private callbacks: MidiCallbacks | null = null;
  private attachedInputs = new Set<string>();

  public async init(callbacks: MidiCallbacks): Promise<MidiDeviceStatus> {
    this.callbacks = callbacks;

    if (typeof navigator === 'undefined' || !('requestMIDIAccess' in navigator)) {
      const status: MidiDeviceStatus = {
        supported: false,
        connected: false,
        deviceNames: [],
        isYamaha: false,
      };
      callbacks.onStatusChange(status);
      return status;
    }

    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.access.onstatechange = () => this.refreshInputs();
      return this.refreshInputs();
    } catch {
      const status: MidiDeviceStatus = {
        supported: false,
        connected: false,
        deviceNames: [],
        isYamaha: false,
      };
      callbacks.onStatusChange(status);
      return status;
    }
  }

  public async rescan(): Promise<MidiDeviceStatus> {
    if (!this.access && this.callbacks) {
      return this.init(this.callbacks);
    }
    return this.refreshInputs();
  }

  public refreshInputs(): MidiDeviceStatus {
    if (!this.access) {
      const empty: MidiDeviceStatus = {
        supported: false,
        connected: false,
        deviceNames: [],
        isYamaha: false,
      };
      this.callbacks?.onStatusChange(empty);
      return empty;
    }

    const deviceNames: string[] = [];
    let isYamaha = false;

    this.access.inputs.forEach((input) => {
      if (input.state === 'connected') {
        const name = input.name || 'Clavier MIDI';
        deviceNames.push(name);
        if (name.toLowerCase().includes('yamaha')) {
          isYamaha = true;
        }
        if (!this.attachedInputs.has(input.id)) {
          this.attachedInputs.add(input.id);
          input.onmidimessage = (ev) => this.handleMessage(ev);
        }
      } else {
        this.attachedInputs.delete(input.id);
      }
    });

    const status: MidiDeviceStatus = {
      supported: true,
      connected: deviceNames.length > 0,
      deviceNames,
      isYamaha,
    };

    this.callbacks?.onStatusChange(status);
    return status;
  }

  private handleMessage(event: MIDIMessageEvent): void {
    const data = event.data;
    if (!data || data.length < 2 || !this.callbacks) return;

    const status = data[0] & 0xf0;
    const data1 = data[1];
    const data2 = data.length > 2 ? data[2] : 0;

    if (status === 0x90) {
      if (data2 > 0) {
        this.callbacks.onNoteOn(data1, data2);
      } else {
        this.callbacks.onNoteOff(data1);
      }
    } else if (status === 0x80) {
      this.callbacks.onNoteOff(data1);
    } else if (status === 0xb0 && data1 === 64) {
      // Sustain pedal CC 64
      this.callbacks.onSustainChange(data2 >= 64);
    }
  }

  public dispose(): void {
    if (this.access) {
      this.access.inputs.forEach((input) => {
        input.onmidimessage = null;
      });
      this.access.onstatechange = null;
    }
    this.attachedInputs.clear();
  }
}

export const webMidiService = new WebMidiManager();
