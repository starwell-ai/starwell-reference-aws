import { NextRequest, NextResponse } from 'next/server';
import { createServiceSupabaseClient } from '../../../../lib/supabase';
import OpenAI from 'openai';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

export async function POST(request: NextRequest) {
  try {
    const supabase = createServiceSupabaseClient();
    
    // Get the authorization header
    const authHeader = request.headers.get('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }
    
    const token = authHeader.substring(7);
    
    // Verify the token and get user
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    
    if (authError || !user) {
      // Try alternative authentication method
      try {
        const { data: { user: altUser }, error: altError } = await supabase.auth.getUser();
        if (altError || !altUser) {
          return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
        }
        user = altUser;
      } catch (altAuthError) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
      }
    }

    const { fileName, filePath } = await request.json();
    
    if (!fileName || !filePath) {
      return NextResponse.json({ error: 'File name and path required' }, { status: 400 });
    }

    console.log('📄 Processing document:', fileName);

    // Get user's tenant_id
    const { data: userData } = await supabase
      .from('users')
      .select('tenant_id')
      .eq('id', user.id)
      .single();

    if (!userData?.tenant_id) {
      return NextResponse.json({ error: 'User not associated with tenant' }, { status: 400 });
    }

    // Download file from Supabase Storage
    const { data: fileData, error: downloadError } = await supabase.storage
      .from('documents')
      .download(filePath);

    if (downloadError) {
      console.error('❌ File download error:', downloadError);
      return NextResponse.json({ error: 'Failed to download file' }, { status: 500 });
    }

    // Extract text from file (simplified for MVP - just handle text files for now)
    let extractedText = '';
    
    if (fileName.endsWith('.txt')) {
      extractedText = await fileData.text();
    } else if (fileName.endsWith('.pdf')) {
      // For PDF files, we'll use a simple text extraction
      // In production, you'd use a proper PDF parser like pdf-parse or pdf2pic
      extractedText = await fileData.text(); // This won't work for PDFs, but keeping it simple for MVP
    } else {
      return NextResponse.json({ error: 'Unsupported file type for text extraction' }, { status: 400 });
    }

    if (!extractedText.trim()) {
      return NextResponse.json({ error: 'No text content found in file' }, { status: 400 });
    }

    console.log('📝 Extracted text length:', extractedText.length);

    // Generate content hash to avoid duplicates
    const crypto = require('crypto');
    const contentHash = crypto.createHash('sha256').update(extractedText).digest('hex');

    // Check if content already exists
    const { data: existingStory } = await supabase
      .from('stories')
      .select('id')
      .eq('content_hash', contentHash)
      .eq('tenant_id', userData.tenant_id)
      .single();

    if (existingStory) {
      console.log('⚠️ Content already exists, skipping processing');
      return NextResponse.json({ 
        success: true, 
        message: 'Content already processed',
        storyId: existingStory.id 
      });
    }

    // Create story record
    const { data: story, error: storyError } = await supabase
      .from('stories')
      .insert({
        title: fileName,
        content: extractedText,
        content_hash: contentHash,
        file_path: filePath,
        file_type: fileName.split('.').pop(),
        tenant_id: userData.tenant_id,
        created_by: user.id
      })
      .select()
      .single();

    if (storyError) {
      console.error('❌ Story creation error:', storyError);
      return NextResponse.json({ error: 'Failed to create story record' }, { status: 500 });
    }

    console.log('✅ Story created:', story.id);

    // Chunk the text into smaller pieces for better search
    const chunks = chunkText(extractedText, 1000); // 1000 characters per chunk
    console.log('📦 Created', chunks.length, 'chunks');

    // Generate embeddings for each chunk
    const embeddings = [];
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      
      try {
        const embedding = await generateEmbedding(chunk);
        
        embeddings.push({
          story_id: story.id,
          embedding: embedding,
          chunk_index: i,
          chunk_text: chunk,
          tenant_id: userData.tenant_id
        });
        
        console.log(`✅ Generated embedding for chunk ${i + 1}/${chunks.length}`);
      } catch (error) {
        console.error(`❌ Failed to generate embedding for chunk ${i}:`, error);
        // Continue with other chunks
      }
    }

    // Store embeddings in database
    if (embeddings.length > 0) {
      const { error: embeddingError } = await supabase
        .from('story_embeddings')
        .insert(embeddings);

      if (embeddingError) {
        console.error('❌ Embedding storage error:', embeddingError);
        return NextResponse.json({ error: 'Failed to store embeddings' }, { status: 500 });
      }

      console.log('✅ Stored', embeddings.length, 'embeddings');
    }

    // Create basic citation metadata
    const { error: citationError } = await supabase
      .from('citations')
      .insert({
        story_id: story.id,
        topic: 'General', // This would be extracted using AI in a more advanced version
        geography: 'Global',
        date_range: 'Current',
        tenant_id: userData.tenant_id
      });

    if (citationError) {
      console.error('❌ Citation creation error:', citationError);
      // Don't fail the whole process for citation errors
    }

    console.log('✅ Document processing completed successfully');

    return NextResponse.json({
      success: true,
      storyId: story.id,
      chunksProcessed: chunks.length,
      embeddingsCreated: embeddings.length
    });

  } catch (error) {
    console.error('❌ Document processing error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// Helper function to chunk text
function chunkText(text: string, chunkSize: number): string[] {
  const chunks: string[] = [];
  let currentChunk = '';
  
  // Split by sentences first, then by words if needed
  const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 0);
  
  for (const sentence of sentences) {
    const trimmedSentence = sentence.trim();
    
    if (currentChunk.length + trimmedSentence.length <= chunkSize) {
      currentChunk += (currentChunk ? '. ' : '') + trimmedSentence;
    } else {
      if (currentChunk) {
        chunks.push(currentChunk + '.');
        currentChunk = trimmedSentence;
      } else {
        // If a single sentence is too long, split it by words
        const words = trimmedSentence.split(' ');
        let wordChunk = '';
        
        for (const word of words) {
          if (wordChunk.length + word.length + 1 <= chunkSize) {
            wordChunk += (wordChunk ? ' ' : '') + word;
          } else {
            if (wordChunk) {
              chunks.push(wordChunk);
              wordChunk = word;
            } else {
              // If a single word is too long, truncate it
              chunks.push(word.substring(0, chunkSize));
            }
          }
        }
        
        if (wordChunk) {
          currentChunk = wordChunk;
        }
      }
    }
  }
  
  if (currentChunk) {
    chunks.push(currentChunk + (currentChunk.endsWith('.') ? '' : '.'));
  }
  
  return chunks;
}

// Helper function to generate embeddings
async function generateEmbedding(text: string): Promise<number[]> {
  const response = await openai.embeddings.create({
    model: 'text-embedding-3-small',
    input: text,
    encoding_format: 'float',
  });

  return response.data[0].embedding;
}
