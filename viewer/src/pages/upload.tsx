import React, { useState, useRef, useEffect } from 'react';
import './upload.css';
import { Link, useNavigate } from 'react-router-dom';
import type { User } from '../types/user';

interface PipelineJob {
  id: string;
  objectName: string;
  folderName: string;
  photoCount: number;
  step: string;
  stepLabel: string;
  progress: number;
  createdAt: string;
  errorMessage?: string;
  modelId?: string;
}

interface SSEPayload {
  step: string;
  label?: string;
  progress?: number;
  error?: string;
  modelId?: string;
}

interface UploadProps {
  user: User;
  /** The backend no longer knows the session, e.g. after a restart. */
  onSignedOut: () => void;
}

const PIPELINE_START_URL = 'http://localhost:8000/api/pipeline/start';

class PipelineRequestError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'PipelineRequestError';
    this.status = status;
  }
}

export function Upload({ user, onSignedOut }: UploadProps) {
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [folderName, setFolderName] = useState<string>('');
  const [objectName, setObjectName] = useState<string>('');
  const [jobs, setJobs] = useState<PipelineJob[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'ACTIVE' | 'COMPLETED'>('ALL');
  const [isUploading, setIsUploading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const jobCount = useRef(0);
  const navigate = useNavigate();

  useEffect(() => {
    const loadSavedModels = async () => {
      try {
        const response = await fetch('http://localhost:8000/api/models', {
          headers: { Authorization: `Bearer ${user.token}` },
        });
        if (response.status === 401) {
          onSignedOut();
          navigate('/login');
          return;
        }
        if (!response.ok) return;

        const models: {
          id: string;
          title: string;
          date: string;
          photoCount?: number;
          folderName?: string;
        }[] = await response.json();

        const completedJobs: PipelineJob[] = models.map((m) => ({
          id: m.id,
          objectName: m.title,
          folderName: m.folderName ?? 'Saved model',
          photoCount: m.photoCount ?? 0,
          step: 'FINISHED',
          stepLabel: 'Done',
          progress: 100,
          createdAt: m.date,
          modelId: m.id,
        }));

        setJobs((prev) => {
          const existingIds = new Set(prev.map((j) => j.id));
          const uniqueSaved = completedJobs.filter((j) => !existingIds.has(j.id));
          return [...prev, ...uniqueSaved];
        });
      } catch (err) {
        console.error('Failed to load saved models:', err);
      }
    };

    loadSavedModels();
  }, [user.token]);

  const handleFolderSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;

    const allFiles = Array.from(e.target.files);

    // The photo types the server accepts; anything else in the folder is left out.
    const imageFiles = allFiles.filter((file) => /\.(jpg|jpeg|png|tif|tiff)$/i.test(file.name));

    if (imageFiles.length > 0) {
      const relativePath = imageFiles[0].webkitRelativePath;
      const extractedFolder = relativePath ? relativePath.split('/')[0] : 'Selected Folder';

      setFolderName(extractedFolder);
      setSelectedFiles(imageFiles);

      if (!objectName) {
        setObjectName(extractedFolder);
      }
    }
  };

  const createInitialJob = (
    objectNameInput: string,
    folderName: string,
    photoCount: number
  ): PipelineJob => {
    jobCount.current += 1;
    const jobId = `JOB #${jobCount.current}`;
    const resolvedName = objectNameInput.trim() || folderName || 'Untitled Object';

    return {
      id: jobId,
      objectName: resolvedName,
      folderName,
      photoCount,
      step: 'UPLOAD',
      stepLabel: 'Uploading photos',
      progress: 0,
      createdAt: 'just now',
    };
  };

  const buildPipelineFormData = (
    objectName: string,
    folderName: string,
    files: File[]
  ): FormData => {
    const formData = new FormData();
    formData.append('object_name', objectName);
    formData.append('folder_name', folderName);
    files.forEach((file) => {
      formData.append('files', file, file.name);
    });
    return formData;
  };

  const parseSSELine = (line: string): SSEPayload | null => {
    if (!line.startsWith('data: ')) return null;

    const rawData = line.replace('data: ', '').trim();
    if (!rawData) return null;

    try {
      return JSON.parse(rawData) as SSEPayload;
    } catch {
      return { step: rawData, label: rawData };
    }
  };

  // fetch cannot report how much of the request body has been sent, so the upload uses XHR.
  const runPipeline = (
    formData: FormData,
    token: string,
    onUploadProgress: (fraction: number) => void,
    onEvent: (payload: SSEPayload) => void
  ): Promise<void> =>
    new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('POST', PIPELINE_START_URL);
      request.setRequestHeader('Authorization', `Bearer ${token}`);

      let read = 0;
      let buffer = '';

      const readEvents = (final: boolean) => {
        buffer += request.responseText.slice(read);
        read = request.responseText.length;

        const lines = buffer.split('\n');
        buffer = final ? '' : (lines.pop() ?? '');

        for (const line of lines) {
          const parsed = parseSSELine(line.trim());
          if (parsed) onEvent(parsed);
        }
      };

      request.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onUploadProgress(event.loaded / event.total);
        }
      };

      request.onprogress = () => readEvents(false);
      request.onerror = () => reject(new Error('Pipeline connection failed'));

      request.onload = () => {
        readEvents(true);

        if (request.status === 401) {
          reject(new PipelineRequestError(401, 'Sign in to upload photos.'));
          return;
        }
        if (request.status < 200 || request.status >= 300) {
          let detail = `Server error (HTTP ${request.status})`;
          try {
            const data = JSON.parse(request.responseText);
            if (typeof data?.detail === 'string') detail = data.detail;
          } catch { }
          reject(new PipelineRequestError(request.status, detail));
          return;
        }
        resolve();
      };

      request.send(formData);
    });

  const resetForm = () => {
    setSelectedFiles([]);
    setFolderName('');
    setObjectName('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleStartPipeline = async () => {
    if (selectedFiles.length === 0) return;

    setIsUploading(true);

    const newJob = createInitialJob(objectName, folderName, selectedFiles.length);
    const formData = buildPipelineFormData(newJob.objectName, folderName, selectedFiles);

    setJobs((prev) => [newJob, ...prev]);
    resetForm();

    try {
      await runPipeline(
        formData,
        user.token,
        (fraction) => updateJobUploadProgress(newJob.id, fraction),
        (payload) => updateJobStatus(newJob.id, payload)
      );
    } catch (err: unknown) {
      if (err instanceof PipelineRequestError && err.status === 401) {
        onSignedOut();
        navigate('/login');
        return;
      }
      const message = err instanceof Error ? err.message : 'Pipeline connection failed';
      updateJobStatus(newJob.id, { step: 'ERROR', label: 'Failed', progress: 0, error: message });
    } finally {
      setIsUploading(false);
    }
  };

  const updateJobUploadProgress = (jobId: string, fraction: number) => {
    setJobs((previousJobs) =>
      previousJobs.map((job) =>
        job.id === jobId
          ? {
            ...job,
            step: 'UPLOAD',
            stepLabel: 'Uploading photos',
            progress: Math.round(fraction * 100),
          }
          : job
      )
    );
  };

  const updateJobStatus = (jobId: string, payload: SSEPayload) => {
    setJobs((previousJobs) =>
      previousJobs.map((job) => {
        if (job.id !== jobId) return job;

        return {
          ...job,
          step: payload.step,
          stepLabel: payload.label ?? payload.step,
          progress: payload.progress ?? job.progress,
          errorMessage: payload.error,
          modelId: payload.modelId ?? job.modelId,
        };
      })
    );
  };

  const filteredJobs = jobs.filter((job) => {
    if (filter === 'ACTIVE') return job.progress < 100 && job.step !== 'ERROR';
    if (filter === 'COMPLETED') return job.progress === 100 || job.step === 'FINISHED';
    return true;
  });

  const latestFinishedJob = jobs.find((job) => job.step === 'FINISHED' && job.modelId);


  return (
    <div className="upload-page">
      <header className="upload-header">
        <small className="eyebrow">DIGITAL COLLECTIONS LAB</small>
        <h1>Photogrammetry pipeline</h1>
        <p>Create high-fidelity 3D records from your image folder and monitor each stage of reconstruction.</p>
      </header>

      <section className="upload-section">
        <h2>1. Upload image folder</h2>
        <p>Select a folder containing a complete photo set for a single collection object.</p>

        <div className="upload-grid">
          <div className="dropzone">
            <p>Choose a folder with photos from your computer</p>

            <input
              ref={fileInputRef}
              type="file"
              // @ts-expect-error 
              webkitdirectory="true"
              directory="true"
              multiple
              onChange={handleFolderSelect}
              hidden
            />

            <button
              type="button"
              className="btn-browse"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
            >
              Browse folder
            </button>
            <p className="hint-text">At least 3 JPG, PNG or TIFF photos</p>
          </div>

          <div className="upload-controls">
            <div className="form-group">
              <label htmlFor="objectName">OBJECT NAME</label>
              <input
                id="objectName"
                type="text"
                placeholder="e.g. Ceramic vessel"
                value={objectName}
                onChange={(e) => setObjectName(e.target.value)}
              />
            </div>

            <div className="form-group">
              <span className="label-text">SELECTED FOLDER</span>
              <div className="selected-box">
                {selectedFiles.length > 0 ? (
                  <div>
                    <strong>📁 {folderName}</strong>
                    <div>{selectedFiles.length} photos ready</div>
                  </div>
                ) : (
                  <span className="empty-text">No folder selected</span>
                )}
              </div>
            </div>

            <button
              type="button"
              className="btn-start"
              onClick={handleStartPipeline}
              disabled={selectedFiles.length === 0 || isUploading}
            >
              {isUploading ? 'Uploading...' : 'Start pipeline →'}
            </button>
          </div>
        </div>
      </section>
      <section className="jobs-section">
        <div className="jobs-header">
          <div>
            <h2>2. Job status (Pipeline view)</h2>
            <small>
              {jobs.filter((j) => j.progress < 100 && j.step !== 'ERROR').length} active jobs
            </small>
          </div>

          <div className="filter-tabs">
            <button type="button" onClick={() => setFilter('ALL')} aria-pressed={filter === 'ALL'}>All</button>
            <button type="button" onClick={() => setFilter('ACTIVE')} aria-pressed={filter === 'ACTIVE'}>Active</button>
            <button type="button" onClick={() => setFilter('COMPLETED')} aria-pressed={filter === 'COMPLETED'}>Completed</button>
          </div>

        </div>

        <div className="jobs-table-wrapper">
          {filteredJobs.length === 0 ? (
            <p className="empty-jobs">
              {filter === 'COMPLETED'
                ? 'No completed models yet.'
                : filter === 'ACTIVE'
                  ? 'No active pipeline jobs running right now.'
                  : 'No pipeline jobs running yet. Select a folder above to start.'}
            </p>
          ) : (
            <table className="jobs-table">
              <thead>
                <tr>
                  <th>Object</th>
                  <th>Folder</th>
                  <th>Photos</th>
                  <th>Status</th>
                  <th>Date</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredJobs.map((job) => {
                  const isDone = job.step === 'FINISHED';
                  const isError = job.step === 'ERROR';

                  return (
                    <tr
                      key={job.id}
                      className={`${isDone ? 'row-completed' : ''} ${isError ? 'row-error' : ''}`}
                    >
                      <td>
                        <strong className="job-title">{job.objectName}</strong>
                        <div className="job-meta">{job.id}</div>
                      </td>
                      <td>{job.folderName}</td>
                      <td>{job.photoCount}</td>
                      <td className="col-status">
                        <div className="job-status-row">
                          <span>
                            {isDone ? (
                              <strong className="status-badge-done">✓ Ready</strong>
                            ) : isError ? (
                              <strong className="status-badge-error">✕ Failed</strong>
                            ) : (
                              <>● {job.stepLabel}</>
                            )}
                          </span>
                          <span>{job.progress}%</span>
                        </div>

                        <progress
                          className={isDone ? 'progress-done' : ''}
                          value={job.progress}
                          max={100}
                        />

                        {job.errorMessage && (
                          <div className="job-error">
                            Error: {job.errorMessage}
                          </div>
                        )}
                      </td>
                      <td className="job-time">{job.createdAt}</td>
                      <td>
                        {isDone && job.modelId ? (
                          <Link
                            to={`/viewer?model=${encodeURIComponent(job.modelId)}`}
                            className="btn-show-model"
                          >
                            Show Model
                          </Link>
                        ) : (
                          <span className="job-meta">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

    </div>
  );
}
