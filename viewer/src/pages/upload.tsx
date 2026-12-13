import { useState } from 'react';
import './upload.css';

export function Upload() {
    const [fileName, setFileName] = useState<string>('');

    return (
        <div className="upload-wrapper">
            <div className="upload-header">
                <p className="upload-subtitle">NEW RECORD</p>
                <h1>Upload 3D Model</h1>
                <p className="upload-desc">
                    Add a photogrammetry scan or 3D mesh (.glb, .gltf) to the digital collection.
                </p>
            </div>

            <form className="upload-form" onSubmit={(e) => e.preventDefault()}>
                <label className="dropzone">
                    <input
                        type="file"
                        accept=".glb,.gltf"
                        onChange={(e) => setFileName(e.target.files?.[0]?.name || '')}
                    />
                    <div className="dropzone-content">
                        <span className="dropzone-icon">⬆</span>
                        <strong>{fileName ? fileName : 'Click to select or drag a .glb / .gltf file'}</strong>
                        <span>Maximum file size: 100 MB</span>
                    </div>
                </label>

                <div className="upload-grid">
                    <div className="form-group">
                        <label>OBJECT TITLE</label>
                        <input type="text" placeholder="e.g. Bronze Amphora" required />
                    </div>

                    <div className="form-group">
                        <label>PERIOD / DATE</label>
                        <input type="text" placeholder="e.g. 2nd century CE" />
                    </div>
                </div>

                <div className="form-group">
                    <label>CATEGORY TAG</label>
                    <select>
                        <option>SCULPTURE</option>
                        <option>NATURAL HISTORY</option>
                        <option>ARCHITECTURE</option>
                        <option>ARTIFACT</option>
                    </select>
                </div>

                <div className="form-group">
                    <label>DESCRIPTION</label>
                    <textarea rows={4} placeholder="Historical context, scan method, or provenance..." />
                </div>

                <div className="upload-actions">
                    <button type="submit" className="btn-primary">Publish to Collection</button>
                </div>
            </form>
        </div>
    );
}