import koffi from "koffi";

function windowsJobs() {
  const kernel = koffi.load("kernel32.dll");
  const basicLimits = koffi.struct({
    processTime: "int64",
    jobTime: "int64",
    flags: "uint32",
    minimumWorkingSet: "size_t",
    maximumWorkingSet: "size_t",
    activeProcessLimit: "uint32",
    affinity: "size_t",
    priorityClass: "uint32",
    schedulingClass: "uint32",
  });
  const ioCounters = koffi.array("uint64", 6);
  const limits = koffi.struct({
    basic: basicLimits,
    io: ioCounters,
    processMemory: "size_t",
    jobMemory: "size_t",
    peakProcessMemory: "size_t",
    peakJobMemory: "size_t",
  });
  const create = kernel.func("void * __stdcall CreateJobObjectW(void *, void *)");
  const setLimits = kernel.func("SetInformationJobObject", "int", ["void *", "int", koffi.pointer(limits), "uint32"]);
  const open = kernel.func("void * __stdcall OpenProcess(uint32, int, uint32)");
  const assign = kernel.func("int __stdcall AssignProcessToJobObject(void *, void *)");
  const close = kernel.func("int __stdcall CloseHandle(void *)");
  return { create, setLimits, open, assign, close, limits };
}

let api: ReturnType<typeof windowsJobs> | undefined;

export function containWindowsProcessTree(pid: number) {
  const { create, setLimits, open, assign, close, limits } = api ??= windowsJobs();
  const job = create(null, null);
  if (!job) throw Error("无法创建 PowerShell 进程组");
  try {
    // JobObjectExtendedLimitInformation, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE.
    if (!setLimits(job, 9, { basic: { flags: 0x2000 }, io: [0, 0, 0, 0, 0, 0] }, koffi.sizeof(limits)))
      throw Error("无法配置 PowerShell 进程组");
    const processHandle = open(0x101, 0, pid);
    if (!processHandle) throw Error("无法取得 PowerShell 进程句柄");
    try {
      if (!assign(job, processHandle)) throw Error("无法监控 PowerShell 进程组");
    } finally {
      close(processHandle);
    }
  } catch (error) {
    close(job);
    throw error;
  }
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    close(job);
  };
}
