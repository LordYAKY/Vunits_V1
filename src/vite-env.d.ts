/// <reference types="vite/client" />

interface Object {
  update?: any;
  getModel?: () => any;
  _model?: any;
  getParameterIndex?: (id: string) => number;
  getParameterDefaultValueByIndex?: (index: number) => number;
  getParameterMinimumValueByIndex?: (index: number) => number;
  getParameterMaximumValueByIndex?: (index: number) => number;
  getPartCount?: () => number;
  getPartId?: (index: number) => string | undefined;
  setParameterValueById?: (id: string, value: number) => void;
  setPartOpacityById?: (id: string, opacity: number) => void;
}
